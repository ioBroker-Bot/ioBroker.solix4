#!/usr/bin/env python3
"""Read-only bridge from anker-solix-api to ioBroker JSON output."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
from typing import Any, Iterable

from aiohttp import ClientSession
from anker_solix_api import api

LOGGER = logging.getLogger("solix4-bridge")
BRIDGE_VERSION = "6.0.2"


def as_number(value: Any) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return float(value)
    try:
        return float(str(value).replace(",", "."))
    except (TypeError, ValueError):
        return None


def find_first(data: Any, keys: Iterable[str]) -> Any:
    wanted = set(keys)
    stack = [data]
    while stack:
        item = stack.pop(0)
        if isinstance(item, dict):
            for key in wanted:
                if key in item and item[key] not in (None, ""):
                    return item[key]
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
    return None


def metric(data: Any, *keys: str) -> float | None:
    return as_number(find_first(data, keys))


def sanitize(value: Any) -> Any:
    secret_keys = {"email", "user", "username", "password", "token", "auth_token", "gtoken", "device_sn", "sn"}
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if key.lower() in secret_keys:
                result[key] = "***"
            else:
                result[key] = sanitize(item)
        return result
    if isinstance(value, list):
        return [sanitize(item) for item in value]
    return value


def select_site(sites: dict[str, Any], site_id: str | None) -> tuple[str, dict[str, Any]]:
    if site_id:
        if site_id not in sites:
            raise RuntimeError(f"Site-ID nicht gefunden: {site_id}; verfügbar: {', '.join(sites.keys())}")
        return site_id, sites[site_id]
    if not sites:
        raise RuntimeError("Keine Anker-Site gefunden")
    first_id = next(iter(sites))
    return first_id, sites[first_id]


def get_path(data: Any, *path: str) -> Any:
    cur = data
    for part in path:
        if not isinstance(cur, dict) or part not in cur:
            return None
        cur = cur[part]
    return cur


TEMP_KEYS = (
    "temperature", "temp", "battery_temperature", "battery_temp",
    "average_temp", "avg_temp", "cell_temperature", "pack_temperature",
    "mos_temperature", "device_temperature", "system_temperature",
    "inverter_temperature", "ambient_temperature", "env_temperature",
    "temperature_c", "temp_c", "max_temperature", "min_temperature",
)
SOC_KEYS = (
    "soc", "battery_soc", "battery_power", "charge_level", "capacity_percent",
    "battery_percentage", "power_percent", "remain_capacity_percent",
)
MODULE_LIST_HINTS = (
    "battery_pack_list", "pack_list", "sub_package_list", "sub_packages",
    "battery_list", "module_list", "modules", "battery_modules",
)


def dict_metric(data: dict[str, Any], keys: Iterable[str]) -> float | None:
    for key in keys:
        if key in data:
            value = as_number(data.get(key))
            if value is not None:
                return value
    return None


def looks_like_module(item: Any) -> bool:
    if not isinstance(item, dict):
        return False
    keys = {str(k).lower() for k in item}
    return bool(keys.intersection(SOC_KEYS) or keys.intersection(TEMP_KEYS)) and bool(
        keys.intersection({"sn", "device_sn", "name", "device_name", "alias_name", "pack_sn", "module_sn"})
        or keys.intersection(SOC_KEYS)
    )


def collect_module_candidates(data: Any) -> list[dict[str, Any]]:
    """Find battery/module dictionaries without assuming one API schema."""
    found: list[dict[str, Any]] = []
    seen: set[int] = set()

    def add(item: Any) -> None:
        if isinstance(item, dict) and id(item) not in seen and looks_like_module(item):
            seen.add(id(item))
            found.append(item)

    def walk(item: Any, parent_key: str = "") -> None:
        if isinstance(item, dict):
            for key, value in item.items():
                key_l = str(key).lower()
                if isinstance(value, list) and any(hint in key_l for hint in MODULE_LIST_HINTS):
                    for entry in value:
                        add(entry)
                walk(value, key_l)
        elif isinstance(item, list):
            for entry in item:
                if any(hint in parent_key for hint in MODULE_LIST_HINTS):
                    add(entry)
                walk(entry, parent_key)

    walk(data)
    return found


def module_result(item: dict[str, Any], index: int) -> dict[str, Any]:
    name = (
        item.get("alias_name") or item.get("device_name") or item.get("name")
        or item.get("pack_name") or item.get("module_name") or f"Modul {index}"
    )
    status_raw = item.get("status_desc", item.get("status"))
    return {
        "index": index,
        "name": str(name),
        "soc": dict_metric(item, SOC_KEYS),
        "temperature": dict_metric(item, TEMP_KEYS),
        "status": None if status_raw in (None, "") else str(status_raw),
    }


def extract_battery_details(site: dict[str, Any], devices: dict[str, Any] | None) -> dict[str, Any]:
    bank_list = get_path(site, "solarbank_info", "solarbank_list")
    main_bank = bank_list[0] if isinstance(bank_list, list) and bank_list and isinstance(bank_list[0], dict) else {}

    expansion_count = int(as_number(main_bank.get("sub_package_num")) or 0)
    total_count = expansion_count + 1 if main_bank else max(1, expansion_count)
    overall_temp = metric(main_bank, *TEMP_KEYS)
    if overall_temp is None:
        overall_temp = metric(site, *TEMP_KEYS)

    detail_source: dict[str, Any] = {"site": site}
    if isinstance(devices, dict):
        detail_source["devices"] = devices

    candidates = collect_module_candidates(detail_source)
    modules = [module_result(item, i + 1) for i, item in enumerate(candidates[:8])]

    # If no explicit pack list is exposed, publish the main bank as module 1.
    if not modules and main_bank:
        modules = [{
            "index": 1,
            "name": str(main_bank.get("alias_name") or main_bank.get("device_name") or "Solarbank Hauptmodul"),
            "soc": dict_metric(main_bank, SOC_KEYS),
            "temperature": dict_metric(main_bank, TEMP_KEYS),
            "status": None if main_bank.get("status") in (None, "") else str(main_bank.get("status")),
        }]

    return {
        "moduleCount": total_count,
        "expansionCount": expansion_count,
        "temperature": overall_temp,
        "modules": modules,
    }




def selected_device(
    devices: dict[str, Any] | None,
    site_id: str,
    device_type: str,
) -> dict[str, Any]:
    if not isinstance(devices, dict):
        return {}
    for dev in devices.values():
        if (
            isinstance(dev, dict)
            and dev.get("site_id") == site_id
            and dev.get("type") == device_type
        ):
            return dev
    return {}


def exact_metric(data: Any, *keys: str) -> float | None:
    if not isinstance(data, dict):
        return None
    for key in keys:
        value = as_number(data.get(key))
        if value is not None:
            return value
    return None


def pv_channels(data: Any) -> dict[str, float | None]:
    result: dict[str, float | None] = {}
    for index in range(1, 5):
        result[f"pv{index}"] = metric(
            data,
            f"solar_power_{index}",
            f"pv{index}_power",
            f"pv_power_{index}",
            f"photovoltaic_power_{index}",
        )
    return result


def temperature_result(*sources: Any) -> dict[str, float | None]:
    device = None
    inverter = None
    ambient = None
    battery = None

    for source in sources:
        if source is None:
            continue
        if device is None:
            device = metric(source, "device_temperature", "system_temperature", "temperature", "temp", "temperature_c", "temp_c")
        if inverter is None:
            inverter = metric(source, "inverter_temperature", "inv_temperature", "mos_temperature")
        if ambient is None:
            ambient = metric(source, "ambient_temperature", "env_temperature", "environment_temperature")
        if battery is None:
            battery = metric(source, "battery_temperature", "battery_temp", "pack_temperature", "cell_temperature", "average_temp", "avg_temp")

    if battery is None:
        battery = device

    return {
        "device": device,
        "inverter": inverter,
        "ambient": ambient,
        "battery": battery,
    }



def sum_metrics(data: Any, keys: Iterable[str]) -> float | None:
    values = []
    for key in keys:
        value = metric(data, key)
        if value is not None:
            values.append(value)
    return sum(values) if values else None


def mqtt_device_for_site(
    mqtt_data: dict[str, Any] | None,
    devices: dict[str, Any] | None,
    site_id: str,
    device_type: str,
) -> dict[str, Any]:
    if not isinstance(mqtt_data, dict) or not isinstance(devices, dict):
        return {}
    for sn, dev in devices.items():
        if (
            isinstance(dev, dict)
            and dev.get("site_id") == site_id
            and dev.get("type") == device_type
            and isinstance(mqtt_data.get(sn), dict)
        ):
            return mqtt_data[sn]
    return {}


def merge_mqtt_power(
    result: dict[str, Any],
    site_id: str,
    devices: dict[str, Any] | None,
    mqtt_data: dict[str, Any] | None,
) -> None:
    bank = mqtt_device_for_site(mqtt_data, devices, site_id, "solarbank")
    meter = mqtt_device_for_site(mqtt_data, devices, site_id, "smartmeter")
    cloud_bank = selected_device(devices, site_id, "solarbank") or {}

    generation = as_number(cloud_bank.get("generation"))
    model = str(cloud_bank.get("device_pn") or cloud_bank.get("model") or "")

    # Generation 4 is primarily identified by its distinctive signed MQTT
    # battery-power fields. Cloud metadata is only a fallback because some
    # API snapshots omit generation/model during the live-value merge.
    generation4_keys = (
        "battery_power_signed",
        "battery_power_signed_total",
        "device_1_battery_power",
        "device_output_power_signed_total",
        "ac_output_power_signed",
    )
    is_generation_4 = (
        any(key in bank for key in generation4_keys)
        or generation == 4
        or model == "AE103"
    )

    used = False

    if is_generation_4 and bank:
        # Solarbank 4 MQTT semantics:
        # - input_power / PV channel sum = current PV input
        # - output_power / AC output = power supplied to the home
        # - battery_power_signed(_total) > 0 = charging
        # - battery_power_signed(_total) < 0 = discharging
        solar = exact_metric(
            bank,
            "input_power",
            "total_photovoltaic_power",
            "photovoltaic_power",
            "pv_power",
            "solar_power",
        )
        if solar is None:
            solar = sum(
                value for value in (
                    exact_metric(bank, "solar_power_1"),
                    exact_metric(bank, "solar_power_2"),
                    exact_metric(bank, "solar_power_3"),
                    exact_metric(bank, "solar_power_4"),
                )
                if value is not None
            ) or None

        # Total household demand, not only the Solarbank AC output.
        # For SB4 the difference between home demand and AC output is supplied
        # by the grid and must remain visible in power.gridImport.
        home = exact_metric(
            bank,
            "home_demand_total",
            "home_demand",
        )

        solarbank_output = exact_metric(
            bank,
            "output_power",
            "ac_output_power_signed",
            "device_output_power_signed_total",
            "ac_output_power",
            "to_home_load",
        )

        signed_battery = exact_metric(
            bank,
            "battery_power_signed_total",
            "battery_power_signed",
            "device_1_battery_power",
        )

        charge = None
        discharge = None
        if signed_battery is not None:
            if signed_battery >= 0:
                charge = signed_battery
                discharge = 0
            else:
                charge = 0
                discharge = abs(signed_battery)
        else:
            charge = exact_metric(bank, "bat_charge_power", "battery_charge_power", "charging_power")
            discharge = exact_metric(bank, "bat_discharge_power", "battery_discharge_power", "discharging_power")

        # SB4 MQTT often omits a dedicated PV-total field. In that case,
        # PV input is the AC output plus battery charging minus discharging.
        # grid_to_battery_power is zero in the normal PV charging scenario.
        if solar is None and solarbank_output is not None:
            solar = max(0, solarbank_output + (charge or 0) - (discharge or 0))

        # Fallback when home_demand is absent: Solarbank output plus live grid
        # import minus export equals the actual household demand.
        if home is None and solarbank_output is not None:
            home = solarbank_output

        # Grid values are authoritative only when the Smart Meter itself
        # supplied MQTT live data. Cloud values can be stale while SB4 MQTT
        # already contains current PV/home/battery values.
        if meter:
            grid_import = exact_metric(meter, "grid_to_home_power", "grid_import_power")
            grid_export = exact_metric(meter, "pv_to_grid_power", "photovoltaic_to_grid_power", "grid_export_power")
        else:
            grid_import = 0
            grid_export = 0

        if home is None and solarbank_output is not None:
            home = max(0, solarbank_output + (grid_import or 0) - (grid_export or 0))

        mqtt_values = {
            "solar": solar,
            "home": home,
            "gridImport": grid_import,
            "gridExport": grid_export,
            "batteryCharge": charge,
            "batteryDischarge": discharge,
        }
    else:
        # Solarbank 2 and compatible devices.
        solar = metric(
            bank,
            "total_photovoltaic_power",
            "photovoltaic_power",
            "input_power",
            "pv_power",
            "solar_power",
        )
        if solar is None:
            solar = sum_metrics(
                bank,
                ("solar_power_1", "solar_power_2", "solar_power_3", "solar_power_4"),
            )

        mqtt_values = {
            "solar": solar,
            "home": metric(
                bank,
                "home_demand",
                "home_load_power",
                "to_home_load",
                "current_home_load",
                "output_power",
                "ac_output_power",
            ),
            "gridImport": metric(
                meter,
                "grid_to_home_power",
                "grid_import_power",
            ),
            "gridExport": metric(
                meter,
                "pv_to_grid_power",
                "photovoltaic_to_grid_power",
                "grid_export_power",
            ),
            "batteryCharge": metric(
                bank,
                "bat_charge_power",
                "battery_charge_power",
                "charging_power",
            ),
            "batteryDischarge": metric(
                bank,
                "bat_discharge_power",
                "battery_discharge_power",
                "discharging_power",
            ),
        }

    for key, value in mqtt_values.items():
        if value is not None:
            result["power"][key] = abs(value)
            used = True

    soc = metric(
        bank,
        "battery_soc_total",
        "main_battery_soc",
        "battery_soc",
        "battery_power",
        "soc",
        "charge_level",
    )
    if soc is not None:
        result["battery"]["soc"] = soc
        used = True

    mqtt_pv = pv_channels(bank)
    for key, value in mqtt_pv.items():
        if value is not None:
            result["pv"][key]["power"] = max(0, value)
            used = True

    temps = temperature_result(bank, meter)
    for key, value in temps.items():
        if value is not None:
            result["temperature"][key] = value
            used = True
    if temps.get("battery") is not None:
        result["battery"]["temperature"] = temps["battery"]

    result["mqtt"] = {
        "connected": bool(mqtt_data),
        "used": used,
        "solarbankValues": bank,
        "smartmeterValues": meter,
        "mapping": "generation4-mqtt" if is_generation_4 else "standard-mqtt",
    }


async def mqtt_snapshot(
    client: Any,
    site_ids: set[str] | None,
    duration: int,
) -> tuple[dict[str, Any], str]:
    mqtt_session = None
    poller_task = None
    try:
        await client.get_bind_devices()
        devices = getattr(client, "devices", {}) or {}
        selected = [
            dev for dev in devices.values()
            if isinstance(dev, dict)
            and (not site_ids or dev.get("site_id") in site_ids)
            and dev.get("type") in ("solarbank", "smartmeter")
            and dev.get("mqtt_supported") is not False
        ]
        if not selected:
            return {}, "Keine MQTT-fähigen Geräte für die gefundenen Sites gefunden"

        mqtt_session = await client.startMqttSession()
        if not mqtt_session or not mqtt_session.is_connected():
            return {}, "MQTT-Verbindung konnte nicht aufgebaut werden"

        topics: set[str] = set()
        trigger_devices: set[str] = set()
        for dev in selected:
            prefix = mqtt_session.get_topic_prefix(deviceDict=dev)
            if prefix:
                topics.add(f"{prefix}#")
            sn = dev.get("device_sn")
            if sn:
                trigger_devices.add(sn)

        default_callback = mqtt_session.message_callback()

        def callback(session: Any, topic: str, message: Any, data: Any, model: str, *args: Any, **kwargs: Any) -> None:
            if callable(default_callback):
                default_callback(session, topic, message, data, model, *args, **kwargs)

        poller_task = asyncio.create_task(
            mqtt_session.message_poller(
                topics=topics,
                trigger_devices=trigger_devices,
                msg_callback=callback,
                timeout=max(15, duration),
            )
        )

        # Wait for subscriptions before requesting an immediate status.
        await asyncio.sleep(2)
        for dev in selected:
            try:
                mqtt_session.status_request(deviceDict=dev, wait_for_publish=2)
            except Exception:
                pass
            try:
                mqtt_session.realtime_trigger(
                    deviceDict=dev,
                    timeout=max(15, duration),
                    wait_for_publish=2,
                )
            except Exception:
                pass

        await asyncio.sleep(max(10, duration))
        return dict(getattr(mqtt_session, "mqtt_data", {}) or {}), ""
    except Exception as exc:
        return {}, f"{type(exc).__name__}: {exc}"
    finally:
        if poller_task:
            poller_task.cancel()
            try:
                await poller_task
            except (asyncio.CancelledError, Exception):
                pass
        if mqtt_session:
            try:
                mqtt_session.cleanup()
            except Exception:
                pass



def site_device_metadata(
    devices: dict[str, Any] | None,
    site_id: str,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "solarbank": None,
        "smartmeter": None,
        "all": [],
    }
    if not isinstance(devices, dict):
        return result

    for serial, dev in devices.items():
        if not isinstance(dev, dict) or dev.get("site_id") != site_id:
            continue

        dev_type = str(dev.get("type") or "unknown")
        item = {
            "serial": serial,
            "type": dev_type,
            "name": dev.get("name") or dev.get("alias") or dev.get("alias_name"),
            "model": dev.get("device_pn"),
            "generation": dev.get("generation"),
            "online": dev.get("status_desc") == "online" or str(dev.get("status")) == "1",
            "firmware": dev.get("sw_version") or dev.get("main_version"),
            "status": dev.get("status_desc") or dev.get("status"),
        }
        result["all"].append(item)

        if dev_type in ("solarbank", "smartmeter") and result[dev_type] is None:
            result[dev_type] = item

    result["all"].sort(key=lambda item: (
        str(item.get("type") or ""),
        str(item.get("name") or ""),
        str(item.get("serial") or ""),
    ))
    return result



def power_setting_candidates(*sources: Any) -> list[dict[str, Any]]:
    """Collect plausible user-facing output-power settings from API/MQTT data."""
    candidates: list[dict[str, Any]] = []
    seen: set[tuple[str, float]] = set()

    preferred_keys = {
        "max_output_power": 100,
        "maximum_output_power": 100,
        "output_power_limit": 98,
        "output_limit": 96,
        "max_system_output_power": 94,
        "max_load": 92,
        "max_load_power": 92,
        "rated_output_power": 90,
        "device_max_output_power": 90,
        "set_output_power": 60,
        "set_system_output_power": 45,
        "preset_system_output_power": 40,
    }

    excluded_fragments = (
        "input",
        "solar",
        "photovoltaic",
        "pv_",
        "battery",
        "charge",
        "discharge",
        "grid",
        "home_demand",
        "current",
        "actual",
        "realtime",
        "real_time",
        "temperature",
    )

    def walk(value: Any, path: str = "") -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                child_path = f"{path}.{key}" if path else str(key)
                if isinstance(child, (dict, list)):
                    walk(child, child_path)
                    continue

                number = as_number(child)
                if number is None or number < 0 or number > 10000:
                    continue

                key_l = str(key).lower()
                path_l = child_path.lower()

                if any(fragment in path_l for fragment in excluded_fragments):
                    continue

                score = preferred_keys.get(key_l, 0)
                if score == 0:
                    if "output" in key_l and ("max" in key_l or "limit" in key_l):
                        score = 88
                    elif "power" in key_l and ("max" in key_l or "limit" in key_l):
                        score = 80
                    elif "output" in key_l and "set" in key_l:
                        score = 55
                    else:
                        continue

                item_key = (child_path, float(number))
                if item_key in seen:
                    continue
                seen.add(item_key)
                candidates.append({
                    "path": child_path,
                    "key": key_l,
                    "value": number,
                    "score": score,
                })
        elif isinstance(value, list):
            for index, child in enumerate(value):
                walk(child, f"{path}[{index}]")

    for source in sources:
        walk(source)

    candidates.sort(
        key=lambda item: (
            item["score"],
            item["value"],
        ),
        reverse=True,
    )
    return candidates


def select_app_output_power(*sources: Any) -> tuple[float | None, str | None, list[dict[str, Any]]]:
    candidates = power_setting_candidates(*sources)
    if not candidates:
        return None, None, []

    # Prefer a true max/limit field. If several equivalent candidates exist,
    # the larger plausible value is normally the app's configured output cap,
    # while 100/200 W fields are internal presets or minimum values.
    selected = candidates[0]
    return selected["value"], selected["path"], candidates


GEN4_FIELD_KEYWORDS = (
    "load",
    "output",
    "input",
    "power",
    "charge",
    "discharge",
    "soc",
    "schedule",
    "mode",
    "grid",
    "export",
    "reserve",
    "cutoff",
    "limit",
    "preset",
    "rate",
    "switch",
)


def collect_gen4_fields(*sources: tuple[str, Any]) -> list[dict[str, Any]]:
    """Collect useful Gen4 configuration fields without inventing meanings."""
    rows: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()

    def walk(value: Any, source_name: str, path: str = "") -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                child_path = f"{path}.{key}" if path else str(key)
                walk(child, source_name, child_path)
            return

        if isinstance(value, list):
            for index, child in enumerate(value):
                walk(child, source_name, f"{path}[{index}]")
            return

        path_lower = path.lower()
        if not any(keyword in path_lower for keyword in GEN4_FIELD_KEYWORDS):
            return

        if value is None or value == "":
            return

        if isinstance(value, (dict, list)):
            return

        identity = (source_name, path)
        if identity in seen:
            return
        seen.add(identity)

        category = "sonstige"
        if "schedule" in path_lower:
            category = "zeitplan"
        elif any(word in path_lower for word in ("charge", "discharge", "soc", "reserve")):
            category = "akku"
        elif any(word in path_lower for word in ("grid", "export")):
            category = "netz"
        elif any(word in path_lower for word in ("output", "input", "power", "load", "limit", "cutoff", "preset")):
            category = "leistung"
        elif any(word in path_lower for word in ("mode", "switch", "rate")):
            category = "modus"

        rows.append({
            "source": source_name,
            "path": path,
            "category": category,
            "value": value,
            "valueType": type(value).__name__,
        })

    for source_name, source in sources:
        walk(source, source_name)

    rows.sort(key=lambda item: (item["category"], item["path"], item["source"]))
    return rows


def first_gen4_value(fields: list[dict[str, Any]], *paths: str) -> Any:
    wanted = {path.lower() for path in paths}
    for item in fields:
        if str(item.get("path", "")).lower() in wanted:
            return item.get("value")
    return None


def site_settings(
    site_id: str,
    devices: dict[str, Any] | None,
    mqtt_data: dict[str, Any] | None,
) -> dict[str, Any]:
    """Return read-only settings actually exposed by Anker data."""
    bank = selected_device(devices, site_id, "solarbank") or {}
    bank_mqtt = mqtt_device_for_site(mqtt_data, devices, site_id, "solarbank") or {}

    def first_value(*values: Any) -> Any:
        for value in values:
            if value is not None and value != "":
                return value
        return None

    def bool_value(*values: Any) -> bool | None:
        value = first_value(*values)
        if value is None:
            return None
        if isinstance(value, bool):
            return value
        number = as_number(value)
        if number is not None:
            return number != 0
        text = str(value).strip().lower()
        if text in ("true", "on", "enabled", "yes"):
            return True
        if text in ("false", "off", "disabled", "no"):
            return False
        return None

    app_output_power, app_output_source, output_candidates = select_app_output_power(
        bank_mqtt,
        bank,
    )

    gen4_fields = collect_gen4_fields(
        ("mqtt", bank_mqtt),
        ("cloud", bank),
    )

    home_load_preset = first_value(
        exact_metric(bank_mqtt, "home_load_preset"),
        exact_metric(bank, "home_load_preset"),
        exact_metric(get_path(bank, "schedule") or {}, "default_home_load"),
        exact_metric(get_path(bank_mqtt, "schedule") or {}, "default_home_load"),
    )

    return {
        # User-facing values
        "appOutputPower": app_output_power,
        "appOutputPowerSource": app_output_source or "",
        "homeLoadPreset": home_load_preset,

        # Raw/internal values retained for diagnostics and scripts
        "outputPowerSetpoint": first_value(
            exact_metric(bank_mqtt, "set_output_power"),
            exact_metric(bank, "set_output_power"),
        ),
        "systemOutputPowerSetpoint": first_value(
            exact_metric(bank_mqtt, "set_system_output_power"),
            exact_metric(bank, "set_system_output_power"),
        ),
        "presetSystemOutputPower": first_value(
            exact_metric(bank_mqtt, "preset_system_output_power"),
            exact_metric(bank, "preset_system_output_power"),
        ),
        "powerCandidates": output_candidates,
        "gen4Fields": gen4_fields,
        "scheduleData": first_value(
            bank_mqtt.get("schedule"),
            bank.get("schedule"),
        ),
        "featureSwitchData": first_value(
            bank_mqtt.get("feature_switch"),
            bank.get("feature_switch"),
        ),
        "operatingMode": first_value(
            exact_metric(bank_mqtt, "usage_mode"),
            exact_metric(bank, "usage_mode"),
            exact_metric(get_path(bank, "mqtt_data") or {}, "usage_mode"),
            exact_metric(bank_mqtt, "working_mode"),
            exact_metric(bank, "working_mode"),
            exact_metric(bank_mqtt, "mode"),
            exact_metric(bank, "mode"),
            first_gen4_value(gen4_fields, "usage_mode", "mqtt_data.usage_mode", "working_mode", "mode"),
        ),
        "currentOutputPower": first_value(
            exact_metric(bank_mqtt, "ac_output_power"),
            exact_metric(bank_mqtt, "output_power"),
            exact_metric(bank, "ac_output_power"),
            exact_metric(bank, "output_power"),
        ),
        "backupReserve": first_value(
            exact_metric(bank_mqtt, "backup_reserve"),
            exact_metric(bank, "backup_reserve"),
        ),
        "backupReserveEnabled": bool_value(
            bank_mqtt.get("backup_reserve_switch"),
            bank.get("backup_reserve_switch"),
            get_path(bank_mqtt, "feature_switch", "backup_reserve_enable"),
            get_path(bank, "feature_switch", "backup_reserve_enable"),
        ),
        "scheduleMaxLoad": first_value(
            exact_metric(get_path(bank_mqtt, "schedule") or {}, "max_load"),
            exact_metric(get_path(bank, "schedule") or {}, "max_load"),
        ),
        "rawMaxLoad": first_value(
            exact_metric(bank_mqtt, "max_load"),
            exact_metric(bank, "max_load"),
        ),

        "chargeUpperLimit": first_value(
            exact_metric(bank_mqtt, "charge_upper_limit"),
            exact_metric(bank, "charge_upper_limit"),
        ),
        "dischargeLowerLimit": first_value(
            exact_metric(bank_mqtt, "discharge_lower_limit"),
            exact_metric(bank, "discharge_lower_limit"),
        ),
        "acInputLimit": first_value(
            exact_metric(bank_mqtt, "ac_input_limit"),
            exact_metric(bank, "ac_input_limit"),
        ),
        "outputCutoff": first_value(
            exact_metric(bank_mqtt, "output_cutoff_data"),
            exact_metric(bank, "output_cutoff_data"),
        ),
        "inputCutoff": first_value(
            exact_metric(bank_mqtt, "input_cutoff_data"),
            exact_metric(bank, "input_cutoff_data"),
        ),
        "activeChargeSoc": first_value(
            exact_metric(bank_mqtt, "active_charge_soc"),
            exact_metric(bank, "active_charge_soc"),
        ),
        "customRateChargeEnabled": bool_value(
            get_path(bank_mqtt, "feature_switch", "custom_rate_charge_enable"),
            get_path(bank, "feature_switch", "custom_rate_charge_enable"),
        ),
        "gridExportDisabled": bool_value(
            bank_mqtt.get("grid_export_disabled"),
            bank.get("grid_export_disabled"),
        ),
        "priorityDischargeEnabled": bool_value(
            bank_mqtt.get("priority_discharge_switch"),
            bank.get("priority_discharge_switch"),
        ),
        "gridChargingActive": bool_value(
            exact_metric(bank_mqtt, "grid_to_battery_power"),
            exact_metric(bank, "grid_to_battery_power"),
        ),
    }


def build_result(site_id: str, site: dict[str, Any], devices: dict[str, Any] | None, raw: bool, mqtt_data: dict[str, Any] | None = None) -> dict[str, Any]:
    # Prefer the already cached energy_details.today values from update_sites().
    # This avoids the heavily rate-limited energy_analysis endpoint.
    today = get_path(site, "energy_details", "today")
    if not isinstance(today, dict):
        today = {}

    def today_metric(name: str, *fallback: str) -> float | None:
        direct = as_number(today.get(name))
        if direct is not None:
            return direct
        return metric(site, *fallback)

    cloud_bank = selected_device(devices, site_id, "solarbank")
    cloud_meter = selected_device(devices, site_id, "smartmeter")
    cloud_pv = pv_channels({"site": site, "device": cloud_bank})
    cloud_temps = temperature_result(cloud_bank, cloud_meter, site)

    result = {
        "bridgeVersion": BRIDGE_VERSION,
        "siteId": site_id,
        "siteName": find_first(site, ("site_name", "home_name", "name")) or site_id,
        "devices": site_device_metadata(devices, site_id),
        "settings": site_settings(site_id, devices, mqtt_data),
        "power": {
            "solar": metric(site, "solar_power", "solar_power_total", "total_photovoltaic_power", "photovoltaic_power", "pv_power"),
            "home": metric(site, "home_load_power", "home_usage_power", "to_home_load", "other_loads_power"),
            "gridImport": metric(site, "grid_to_home_power", "grid_import_power", "grid_imported_power"),
            "gridExport": metric(site, "photovoltaic_to_grid_power", "grid_export_power", "solar_to_grid_power"),
            "batteryCharge": metric(site, "battery_charge_power", "bat_charge_power", "charging_power"),
            "batteryDischarge": metric(site, "battery_discharge_power", "bat_discharge_power", "discharging_power"),
        },
        "pv": {
            "pv1": {"power": cloud_pv.get("pv1"), "today": today_metric("solar_production_pv1", "daily_solar_production_pv1")},
            "pv2": {"power": cloud_pv.get("pv2"), "today": today_metric("solar_production_pv2", "daily_solar_production_pv2")},
            "pv3": {"power": cloud_pv.get("pv3"), "today": today_metric("solar_production_pv3", "daily_solar_production_pv3")},
            "pv4": {"power": cloud_pv.get("pv4"), "today": today_metric("solar_production_pv4", "daily_solar_production_pv4")},
        },
        "temperature": cloud_temps,
        "battery": {
            "soc": metric(site, "battery_power", "soc", "battery_soc", "charge_level"),
            **extract_battery_details(site, devices),
        },
        "energy": {
            "date": today.get("date"),
            "today": {
                "solar": today_metric("solar_production", "daily_solar_production", "solar_total"),
                "gridImport": today_metric("grid_to_home", "daily_grid_import", "grid_imported_total", "grid_to_home_total"),
                "gridExport": today_metric("solar_to_grid", "daily_grid_export", "daily_solar_to_grid", "solar_to_grid_total"),
                "home": today_metric("home_usage", "daily_home_usage", "home_usage_total"),
                "batteryCharge": today_metric("battery_charge", "daily_charge_energy", "charge_total"),
                "batteryDischarge": today_metric("battery_discharge", "daily_discharge_energy", "discharge_total"),
            },
        },
    }
    if result["temperature"].get("battery") is not None:
        result["battery"]["temperature"] = result["temperature"]["battery"]

    if mqtt_data:
        merge_mqtt_power(result, site_id, devices, mqtt_data)
    else:
        result["mqtt"] = {"connected": False, "used": False}

    if raw:
        result["raw"] = sanitize({
            "site": site,
            "devices": devices or {},
            "mqtt": mqtt_data or {},
        })
    return result


def find_limit_readback(response: Any) -> int | None:
    """Find the output limit returned by get_power_limit without guessing from live power."""
    preferred_keys = (
        "legal_power_limit",
        "legal_limit",
        "all_power_limit",
        "power_limit",
        "limit_real",
        "limit",
    )

    def walk(value: Any) -> int | None:
        if isinstance(value, dict):
            for key in preferred_keys:
                if key in value:
                    parsed = as_number(value.get(key))
                    if parsed is not None and parsed >= 0:
                        return round(parsed)
            for child in value.values():
                found = walk(child)
                if found is not None:
                    return found
        elif isinstance(value, list):
            for child in value:
                found = walk(child)
                if found is not None:
                    return found
        return None

    return walk(response)


async def set_output_power(args: argparse.Namespace) -> dict[str, Any]:
    username = os.environ.get("ANKERUSER", "")
    password = os.environ.get("ANKERPASSWORD", "")
    if not username or not password:
        raise RuntimeError("ANKERUSER oder ANKERPASSWORD fehlt")
    if not args.site_id:
        raise RuntimeError("Site-ID fehlt")
    if not args.device_sn:
        raise RuntimeError("Geräte-Seriennummer fehlt")

    requested = int(args.set_output_power)
    if requested < 0 or requested > 2500:
        raise ValueError("Ausgangsleistung muss zwischen 0 und 2500 W liegen")

    async with ClientSession() as session:
        client = api.AnkerSolixApi(username, password, args.country, session, LOGGER)
        await client.update_sites()
        await client.update_device_details()

        device = (getattr(client, "devices", None) or {}).get(args.device_sn, {})
        if not isinstance(device, dict):
            device = {}

        model = str(device.get("device_pn") or "")
        generation = int(device.get("generation") or 0)
        if model and model != "AE103" and generation < 3:
            raise RuntimeError(
                f"Schreibzugriff ist in Version 6.0.0 nur für Generation >=3 getestet "
                f"(erkannt: {model or 'unbekannt'}, Generation {generation})"
            )

        response = await client.set_power_limit(
            siteId=args.site_id,
            deviceSn=args.device_sn,
            ac_output=requested,
        )
        if response is False:
            raise RuntimeError("Anker API hat den Schreibbefehl abgelehnt")

        readback = find_limit_readback(response)
        return {
            "success": True,
            "command": "set_output_power",
            "siteId": args.site_id,
            "deviceSn": args.device_sn,
            "model": model or None,
            "generation": generation,
            "requested": requested,
            "readback": readback,
            "verified": readback == requested if readback is not None else False,
            "response": sanitize(response),
            "timestamp": datetime.now().astimezone().isoformat(),
        }


async def query(args: argparse.Namespace) -> dict[str, Any]:
    username = os.environ.get("ANKERUSER", "")
    password = os.environ.get("ANKERPASSWORD", "")
    if not username or not password:
        raise RuntimeError("ANKERUSER oder ANKERPASSWORD fehlt")

    async with ClientSession() as session:
        client = api.AnkerSolixApi(username, password, args.country, session, LOGGER)
        await client.update_sites()

        if args.details:
            await client.update_device_details()
            await client.update_site_details()

        energy_error = ""
        if args.energy_fallback:
            try:
                await client.update_device_energy()
            except Exception as exc:
                # Live/site data remain usable even when the heavily limited
                # energy endpoint returns 429 or throttles.
                energy_error = f"{type(exc).__name__}: {exc}"

        site_id, site = select_site(client.sites, args.site_id)

        mqtt_data: dict[str, Any] = {}
        mqtt_error = ""
        if args.mqtt:
            mqtt_data, mqtt_error = await mqtt_snapshot(
                client,
                set(client.sites.keys()),
                max(10, min(60, args.mqtt_duration)),
            )

        devices = getattr(client, "devices", None)
        result = build_result(
            site_id,
            site,
            devices,
            False,
            mqtt_data,
        )

        result["sites"] = [
            build_result(
                current_site_id,
                current_site,
                devices,
                False,
                mqtt_data,
            )
            for current_site_id, current_site in client.sites.items()
        ]

        if args.raw:
            result["raw"] = sanitize({
                "sites": client.sites,
                "devices": devices or {},
                "mqtt": mqtt_data or {},
            })

        if energy_error:
            result["energyError"] = energy_error
        if mqtt_error:
            result["mqttError"] = mqtt_error
        return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--country", default="DE")
    parser.add_argument("--site-id", default=None)
    parser.add_argument("--details", action="store_true")
    parser.add_argument("--energy-fallback", action="store_true")
    parser.add_argument("--mqtt", action="store_true")
    parser.add_argument("--mqtt-duration", type=int, default=20)
    parser.add_argument("--raw", action="store_true")
    parser.add_argument("--set-output-power", type=int, default=None)
    parser.add_argument("--device-sn", default=None)
    args = parser.parse_args()

    try:
        if args.set_output_power is not None:
            result = asyncio.run(set_output_power(args))
        else:
            result = asyncio.run(query(args))
        print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
        return 0
    except Exception as exc:  # single clean error for Node.js
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
