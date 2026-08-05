
'use strict';

const utils = require('@iobroker/adapter-core');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { ADAPTER_VERSION, RUNTIME_SCHEMA, DEFAULT_POLL_SECONDS, PYTHON_REQUIREMENTS } = require('./lib/constants');
const { FIXED_STATE_DEFINITIONS, moduleStateDefinitions } = require('./lib/state-definitions');
const { classifyHealth, elapsedMilliseconds, safeErrorMessage } = require('./lib/diagnostics');

class Solix4 extends utils.Adapter {
    constructor(options = {}) {
        super({ ...options, name: 'solix4' });
        this.timer = null;
        this.running = false;
        this.setupRunning = false;
        this.lastDetails = 0;
        this.lastEnergy = 0;
        this.lastSampleTs = 0;
        this.integrationDate = '';
        this.integrated = {};
        this.integrationLoaded = false;
        this.siteIntegrationLoaded = false;
        this.siteIntegrations = {};
        this.siteKeyById = new Map();
        this.successfulPolls = 0;
        this.failedPolls = 0;
        this.controlRunning = false;
        this.siteControlTargets = new Map();

        this.dataDir = path.resolve(__dirname, '..', '..', 'iobroker-data', this.namespace);
        this.runtimeDir = path.join(this.dataDir, 'venv');
        this.runtimePython = path.join(this.runtimeDir, 'bin', 'python');
        this.cacheDir = path.join(this.dataDir, 'cache');
        this.authDir = path.join(this.dataDir, 'auth');
        this.logDir = path.join(this.dataDir, 'log');
        this.runtimeMarker = path.join(this.dataDir, 'runtime.json');
        this.integrationFile = path.join(this.dataDir, 'integration.json');
        this.siteIntegrationFile = path.join(this.dataDir, 'site-integrations.json');

        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    async onReady() {
        await this.ensureObjects();
        await this.setStateAsync('info.connection', false, true);
        await this.setStateAsync('info.adapterVersion', this.version || ADAPTER_VERSION, true);
        await this.setStateAsync('info.runtimePath', this.runtimePython, true);

        const runtimeReady = await this.ensurePythonRuntime();
        if (!runtimeReady) return;

        await this.loadIntegrationState();
        await this.loadSiteIntegrationState();
        this.subscribeStates('sites.*.control.*');

        if (!this.config.username || !this.config.password) {
            await this.setStateAsync('info.setupStatus', 'bereit – Zugangsdaten fehlen', true);
            await this.setStateAsync('info.health', 'Konfiguration unvollständig', true);
            await this.setError('Anker-Zugangsdaten fehlen');
            return;
        }

        await this.setStateAsync('info.setupStatus', 'bereit', true);
        const interval = Math.max(60, Number(this.config.pollInterval) || DEFAULT_POLL_SECONDS) * 1000;
        await this.poll();
        this.timer = this.setInterval(() => this.poll(), interval);
    }

    async ensureObjects() {
        for (const [id, [name, type, role, unit, write]] of Object.entries(FIXED_STATE_DEFINITIONS)) {
            await this.extendObjectAsync(id, {
                type: 'state',
                common: { name, type, role, read: true, write, ...(unit ? { unit } : {}) },
                native: {}
            });
        }

        for (const [id, [name, type, role, unit]] of Object.entries(moduleStateDefinitions(8))) {
            await this.extendObjectAsync(id, {
                type: 'state',
                common: { name, type, role, read: true, write: false, ...(unit ? { unit } : {}) },
                native: {}
            });
        }
    }

    async ensurePythonRuntime() {
        if (this.setupRunning) return false;
        this.setupRunning = true;

        try {
            await Promise.all([
                fsp.mkdir(this.dataDir, { recursive: true }),
                fsp.mkdir(this.cacheDir, { recursive: true }),
                fsp.mkdir(this.authDir, { recursive: true }),
                fsp.mkdir(this.logDir, { recursive: true })
            ]);

            await this.setStateAsync('info.runtimePath', this.runtimePython, true);
            await this.setStateAsync('info.pythonReady', false, true);
            await this.setStateAsync('info.dependenciesReady', false, true);

            if (await this.runtimeIsReady()) {
                await this.setStateAsync('info.pythonReady', true, true);
                await this.setStateAsync('info.dependenciesReady', true, true);
                await this.setStateAsync('info.setupStatus', 'bereit', true);
                return true;
            }

            if (this.config.autoSetup === false) {
                await this.setStateAsync('info.setupStatus', 'Python-Einrichtung erforderlich', true);
                await this.setError(`Python-Laufzeit fehlt: ${this.runtimePython}`);
                return false;
            }

            await this.setStateAsync('info.setupStatus', 'Python wird eingerichtet', true);
            this.log.info(`Richte Python-Laufzeit automatisch ein: ${this.runtimeDir}`);

            const systemPython = await this.findSystemPython();
            if (!systemPython) {
                throw new Error('Python 3.12 oder 3.13 wurde nicht gefunden. Bitte Python >=3.12 inklusive venv installieren.');
            }

            await fsp.rm(this.runtimeDir, { recursive: true, force: true });
            await this.runProcess(systemPython, ['-m', 'venv', this.runtimeDir], {
                timeoutMs: 300000,
                description: 'Virtuelle Python-Umgebung anlegen'
            });
            await this.setStateAsync('info.pythonReady', true, true);

            await this.setStateAsync('info.setupStatus', 'Python-Pakete werden installiert', true);
            await this.runProcess(this.runtimePython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--upgrade', 'pip', 'wheel'], {
                timeoutMs: 600000,
                description: 'pip aktualisieren'
            });
            await this.runProcess(this.runtimePython, ['-m', 'pip', 'install', '--disable-pip-version-check', ...PYTHON_REQUIREMENTS], {
                timeoutMs: 900000,
                description: 'Python-Abhängigkeiten installieren'
            });

            const marker = {
                schema: RUNTIME_SCHEMA,
                requirements: PYTHON_REQUIREMENTS,
                createdAt: new Date().toISOString(),
                adapterVersion: this.version || ADAPTER_VERSION
            };
            await fsp.writeFile(this.runtimeMarker, JSON.stringify(marker, null, 2), 'utf8');

            if (!(await this.runtimeIsReady())) {
                throw new Error('Python-Laufzeit wurde eingerichtet, die Importprüfung ist jedoch fehlgeschlagen.');
            }

            await this.setStateAsync('info.pythonReady', true, true);
            await this.setStateAsync('info.dependenciesReady', true, true);
            await this.setStateAsync('info.setupLastRun', new Date().toISOString(), true);
            await this.setStateAsync('info.setupStatus', 'bereit', true);
            await this.setStateAsync('info.lastError', '', true);
            this.log.info('Python-Laufzeit ist bereit.');
            return true;
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await this.setStateAsync('info.pythonReady', fs.existsSync(this.runtimePython), true);
            await this.setStateAsync('info.dependenciesReady', false, true);
            await this.setStateAsync('info.setupStatus', 'Einrichtung fehlgeschlagen', true);
            await this.setError(message);
            return false;
        } finally {
            this.setupRunning = false;
        }
    }

    async runtimeIsReady() {
        if (!fs.existsSync(this.runtimePython)) return false;
        try {
            let marker = null;
            try {
                marker = JSON.parse(await fsp.readFile(this.runtimeMarker, 'utf8'));
            } catch {
                marker = null;
            }
            if (!marker || marker.schema !== RUNTIME_SCHEMA) return false;

            await this.runProcess(this.runtimePython, ['-c', 'import aiohttp,aiofiles,paho.mqtt.client,cryptography,anker_solix_api; print("OK")'], {
                timeoutMs: 30000,
                description: 'Python-Importprüfung',
                quiet: true
            });
            return true;
        } catch {
            return false;
        }
    }

    async findSystemPython() {
        // Die Anker-Bibliothek benötigt mindestens Python 3.12.
        // Versionsgebundene Programme werden zuerst geprüft, damit ein älteres
        // /usr/bin/python3 nicht versehentlich bevorzugt wird.
        const candidates = [
            '/usr/local/bin/python3.13',
            '/usr/bin/python3.13',
            '/usr/local/bin/python3.12',
            '/usr/bin/python3.12',
            'python3.13',
            'python3.12',
            '/usr/local/bin/python3',
            '/usr/bin/python3',
            'python3'
        ];

        const checked = [];

        for (const candidate of candidates) {
            if (candidate.includes('/') && !fs.existsSync(candidate)) continue;

            try {
                const result = await this.runProcess(
                    candidate,
                    [
                        '-c',
                        'import json,sys; print(json.dumps({"executable":sys.executable,"major":sys.version_info.major,"minor":sys.version_info.minor,"version":sys.version.split()[0]})); raise SystemExit(0 if sys.version_info >= (3,12) else 12)'
                    ],
                    {
                        timeoutMs: 15000,
                        description: `Python-Version prüfen: ${candidate}`,
                        quiet: true
                    }
                );

                let detected = candidate;
                try {
                    const info = JSON.parse(String(result.stdout || '').trim());
                    detected = info.executable || candidate;
                    this.log.info(`Geeignete Python-Version gefunden: ${info.version} (${detected})`);
                } catch {
                    this.log.info(`Geeignete Python-Version gefunden: ${candidate}`);
                }

                return detected;
            } catch (error) {
                checked.push(candidate);
            }
        }

        this.log.error(
            `Keine geeignete Python-Version gefunden. Geprüft: ${checked.join(', ') || 'keine ausführbaren Kandidaten'}`
        );
        return null;
    }

    runProcess(command, args, options = {}) {
        const timeoutMs = options.timeoutMs || 180000;
        const description = options.description || command;
        const quiet = options.quiet === true;
        return new Promise((resolve, reject) => {
            const child = spawn(command, args, {
                cwd: this.dataDir,
                env: { ...process.env, HOME: this.authDir, PIP_DISABLE_PIP_VERSION_CHECK: '1' },
                stdio: ['ignore', 'pipe', 'pipe']
            });
            let stdout = '';
            let stderr = '';
            let settled = false;

            const finish = (fn, value) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                fn(value);
            };

            const timer = setTimeout(() => {
                child.kill('SIGKILL');
                finish(reject, new Error(`${description} nach ${Math.round(timeoutMs / 1000)}s abgebrochen`));
            }, timeoutMs);

            child.stdout.on('data', chunk => {
                const text = chunk.toString();
                stdout += text;
                if (!quiet) this.log.debug(text.trim());
            });
            child.stderr.on('data', chunk => {
                const text = chunk.toString();
                stderr += text;
                if (!quiet) this.log.debug(text.trim());
            });
            child.on('error', err => finish(reject, new Error(`${description}: ${err.message}`)));
            child.on('close', code => {
                if (code === 0) {
                    finish(resolve, { stdout, stderr });
                } else {
                    const detail = (stderr || stdout || `Exit-Code ${code}`).trim().slice(-3000);
                    let hint = '';
                    if (/ensurepip|python3-venv|venv/i.test(detail)) {
                        hint = ' Unter Debian/Ubuntu bitte installieren: sudo apt install python3-venv';
                    }
                    finish(reject, new Error(`${description} fehlgeschlagen: ${detail}${hint}`));
                }
            });
        });
    }

    async poll() {
        if (this.running) return;
        this.running = true;
        const pollStartedAt = Date.now();

        try {
            const now = Date.now();
            const detailsInterval = Math.max(3600, Number(this.config.detailsInterval) || 3600) * 1000;
            const energyFallbackInterval = Math.max(21600, Number(this.config.energyFallbackInterval) || 21600) * 1000;

            if (!this.lastEnergy) {
                const stored = await this.getStateAsync('info.lastEnergyUpdate');
                const parsed = stored?.val ? Date.parse(String(stored.val)) : NaN;
                if (Number.isFinite(parsed)) this.lastEnergy = parsed;
            }

            const includeDetails = now - this.lastDetails >= detailsInterval;
            const includeEnergyFallback = this.config.energyFallback === true && now - this.lastEnergy >= energyFallbackInterval;
            const result = await this.runBridge(includeDetails, includeEnergyFallback);

            if (includeDetails) this.lastDetails = now;
            if (includeEnergyFallback && !result.energyError) {
                this.lastEnergy = now;
                await this.setStateAsync('info.lastEnergyUpdate', new Date(now).toISOString(), true);
            }

            await this.integrateLiveEnergy(result, now);
            await this.integrateSiteEnergy(result.sites, now);
            await this.applyResult(result);
            await this.cleanupLegacySiteObjects(result.sites);
            await this.applySites(result.sites);
            await this.applyOverview(result.sites);
            const sites = Array.isArray(result.sites) ? result.sites : [];
            const allDevices = sites.flatMap(site =>
                Array.isArray(site?.devices?.all) ? site.devices.all : []
            );

            await this.setStateAsync('info.siteCount', sites.length, true);
            await this.setStateAsync('info.deviceCount', allDevices.length, true);
            await this.setStateAsync(
                'info.onlineDeviceCount',
                allDevices.filter(device => device?.online === true).length,
                true
            );
            await this.setStateAsync(
                'info.offlineDeviceCount',
                allDevices.filter(device => device?.online === false).length,
                true
            );
            await this.setStateAsync('info.mqttConnected', result.mqtt?.connected === true, true);
            await this.setStateAsync('info.mqttUsed', result.mqtt?.used === true, true);
            await this.setStateAsync('info.mqttLastError', result.mqttError || '', true);
            if (result.mqtt?.connected) {
                await this.setStateAsync('info.mqttLastUpdate', new Date().toISOString(), true);
            }
            await this.setStateAsync('info.pythonReady', true, true);
            await this.setStateAsync('info.dependenciesReady', true, true);
            await this.setStateAsync('info.connection', true, true);
            await this.setStateAsync('info.lastError', result.energyError || '', true);
            await this.setStateAsync('info.lastUpdate', new Date().toISOString(), true);
            await this.setStateAsync('info.lastSuccessfulPoll', new Date().toISOString(), true);
            this.successfulPolls += 1;
            await this.setStateAsync('info.health', classifyHealth(result), true);
            await this.setStateAsync('info.successfulPolls', this.successfulPolls, true);
            await this.setStateAsync('info.lastDataSource', result.mqtt?.used ? 'MQTT' : 'Cloud', true);

            if (result.energyError && /429|Too Many Requests|request limit/i.test(result.energyError)) {
                await this.setStateAsync('info.apiThrottleUntil', new Date(Date.now() + 3600000).toISOString(), true);
            } else {
                await this.setStateAsync('info.apiThrottleUntil', '', true);
            }
        } catch (err) {
            await this.setStateAsync('info.connection', false, true);
            const message = err instanceof Error ? err.message : String(err);
            if (/429|Too Many Requests|request limit/i.test(message)) {
                await this.setStateAsync('info.apiThrottleUntil', new Date(Date.now() + 3600000).toISOString(), true);
            }
            this.failedPolls += 1;
            await this.setStateAsync('info.health', classifyHealth(null, error), true);
            await this.setStateAsync('info.failedPolls', this.failedPolls, true);
            await this.setError(message);
        } finally {
            await this.setStateAsync('info.pollDurationMs', elapsedMilliseconds(pollStartedAt), true);
            this.running = false;
        }
    }

    runBridge(includeDetails, includeEnergyFallback) {
        return new Promise((resolve, reject) => {
            const script = path.join(__dirname, 'python', 'bridge.py');
            const args = [script, '--country', String(this.config.country || 'DE').trim().toUpperCase()];
            const siteId = String(this.config.siteId || '').trim();
            if (siteId) args.push('--site-id', siteId);
            if (includeDetails) args.push('--details');
            if (includeEnergyFallback) args.push('--energy-fallback');
            if (this.config.enableMqtt !== false) {
                args.push('--mqtt');
                args.push('--mqtt-duration', String(Math.max(10, Math.min(60, Number(this.config.mqttDuration) || 20))));
            }
            if (this.config.debugRaw) args.push('--raw');

            const env = {
                ...process.env,
                HOME: this.authDir,
                ANKERUSER: String(this.config.username).trim(),
                ANKERPASSWORD: String(this.config.password)
            };
            const child = spawn(this.runtimePython, args, {
                cwd: this.cacheDir,
                env,
                stdio: ['ignore', 'pipe', 'pipe']
            });
            let stdout = '';
            let stderr = '';
            const timeoutMs = Math.max(30, Number(this.config.timeout) || 180) * 1000;
            const timeout = setTimeout(() => {
                child.kill('SIGKILL');
                reject(new Error(`Python-Abfrage nach ${timeoutMs / 1000}s abgebrochen`));
            }, timeoutMs);

            child.stdout.on('data', chunk => { stdout += chunk.toString(); });
            child.stderr.on('data', chunk => { stderr += chunk.toString(); });
            child.on('error', err => {
                clearTimeout(timeout);
                reject(new Error(`Python konnte nicht gestartet werden: ${err.message}`));
            });
            child.on('close', code => {
                clearTimeout(timeout);
                if (code !== 0) {
                    reject(new Error((stderr || stdout || `Python Exit-Code ${code}`).trim().slice(-3000)));
                    return;
                }
                try {
                    const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
                    resolve(JSON.parse(lines[lines.length - 1] || '{}'));
                } catch {
                    reject(new Error(`Ungültige Python-Antwort: ${stdout.slice(-1500)}`));
                }
            });
        });
    }

    async loadIntegrationState() {
        if (this.integrationLoaded) return;
        this.integrationLoaded = true;
        const today = this.localDateKey(Date.now());
        try {
            const stored = JSON.parse(await fsp.readFile(this.integrationFile, 'utf8'));
            if (stored?.date === today && stored?.totals && typeof stored.totals === 'object') {
                this.integrationDate = today;
                this.integrated = {
                    solar: Number(stored.totals.solar) || 0,
                    gridImport: Number(stored.totals.gridImport) || 0,
                    gridExport: Number(stored.totals.gridExport) || 0,
                    home: Number(stored.totals.home) || 0,
                    batteryCharge: Number(stored.totals.batteryCharge) || 0,
                    batteryDischarge: Number(stored.totals.batteryDischarge) || 0,
                    pv1: Number(stored.totals.pv1) || 0,
                    pv2: Number(stored.totals.pv2) || 0,
                    pv3: Number(stored.totals.pv3) || 0,
                    pv4: Number(stored.totals.pv4) || 0
                };
                this.lastSampleTs = Number(stored.lastSampleTs) || 0;
                await this.setStateAsync('energy.integrationDate', today, true);
                await this.setStateAsync('info.integrationPersisted', true, true);
                return;
            }
        } catch {
            // Beim ersten Start existiert noch keine Integrationsdatei.
        }

        // Bestehende ioBroker-Tageswerte als Startwert übernehmen, damit ein
        // Adapterupdate am selben Tag den bereits integrierten Ertrag nicht löscht.
        this.integrationDate = today;
        this.integrated = {};
        for (const key of ['solar', 'gridImport', 'gridExport', 'home', 'batteryCharge', 'batteryDischarge', 'pv1', 'pv2', 'pv3', 'pv4']) {
            const state = await this.getStateAsync(`energy.today.${key}`);
            const value = Number(state?.val);
            this.integrated[key] = Number.isFinite(value) && value >= 0 ? value : 0;
        }
        this.lastSampleTs = 0;
        await this.persistIntegrationState();
    }

    async persistIntegrationState() {
        try {
            await fsp.mkdir(this.dataDir, { recursive: true });
            const temp = `${this.integrationFile}.tmp`;
            const content = {
                version: 1,
                date: this.integrationDate,
                totals: this.integrated,
                lastSampleTs: this.lastSampleTs,
                updatedAt: new Date().toISOString()
            };
            await fsp.writeFile(temp, JSON.stringify(content, null, 2), 'utf8');
            await fsp.rename(temp, this.integrationFile);
            await this.setStateAsync('info.integrationPersisted', true, true);
        } catch (err) {
            await this.setStateAsync('info.integrationPersisted', false, true);
            this.log.warn(`Tagesintegration konnte nicht gespeichert werden: ${err instanceof Error ? err.message : err}`);
        }
    }

    localDateKey(ts) {
        const d = new Date(ts);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    async integrateLiveEnergy(data, now) {
        if (!this.integrationLoaded) await this.loadIntegrationState();
        const dateKey = this.localDateKey(now);
        if (this.integrationDate !== dateKey) {
            this.integrationDate = dateKey;
            this.integrated = {
                solar: 0, gridImport: 0, gridExport: 0, home: 0,
                batteryCharge: 0, batteryDischarge: 0,
                pv1: 0, pv2: 0, pv3: 0, pv4: 0
            };
            this.lastSampleTs = now;
            await this.setStateAsync('energy.integrationDate', dateKey, true);
            await this.persistIntegrationState();
            return;
        }

        if (!this.lastSampleTs) {
            this.lastSampleTs = now;
            await this.persistIntegrationState();
            return;
        }

        const configured = Math.max(60, Number(this.config.pollInterval) || DEFAULT_POLL_SECONDS) * 1000;
        const elapsedMs = Math.min(Math.max(0, now - this.lastSampleTs), configured * 2);
        this.lastSampleTs = now;
        const hours = elapsedMs / 3600000;
        const map = {
            solar: data.power?.solar,
            gridImport: data.power?.gridImport,
            gridExport: data.power?.gridExport,
            home: data.power?.home,
            batteryCharge: data.power?.batteryCharge,
            batteryDischarge: data.power?.batteryDischarge,
            pv1: data.pv?.pv1?.power,
            pv2: data.pv?.pv2?.power,
            pv3: data.pv?.pv3?.power,
            pv4: data.pv?.pv4?.power
        };
        for (const [key, watts] of Object.entries(map)) {
            const n = Number(watts);
            if (Number.isFinite(n) && n >= 0) {
                this.integrated[key] = Math.max(0, Number(this.integrated[key] || 0) + n * hours / 1000);
            }
        }
        await this.persistIntegrationState();
    }

    chooseEnergy(cloudValue, key) {
        const cloud = Number(cloudValue);
        const local = Number(this.integrated[key] || 0);
        if (Number.isFinite(cloud) && cloud > 0) return { value: cloud, source: 'Anker Cloud' };
        return { value: Math.round(local * 1000) / 1000, source: 'lokal integriert' };
    }

    async applyResult(data) {
        const energyValues = {
            solar: this.chooseEnergy(data.energy?.today?.solar, 'solar'),
            gridImport: this.chooseEnergy(data.energy?.today?.gridImport, 'gridImport'),
            gridExport: this.chooseEnergy(data.energy?.today?.gridExport, 'gridExport'),
            home: this.chooseEnergy(data.energy?.today?.home, 'home'),
            batteryCharge: this.chooseEnergy(data.energy?.today?.batteryCharge, 'batteryCharge'),
            batteryDischarge: this.chooseEnergy(data.energy?.today?.batteryDischarge, 'batteryDischarge'),
            pv1: this.chooseEnergy(data.pv?.pv1?.today, 'pv1'),
            pv2: this.chooseEnergy(data.pv?.pv2?.today, 'pv2'),
            pv3: this.chooseEnergy(data.pv?.pv3?.today, 'pv3'),
            pv4: this.chooseEnergy(data.pv?.pv4?.today, 'pv4')
        };
        let source = Object.values(energyValues).some(entry => entry.source === 'Anker Cloud') ? 'Anker Cloud / lokal' : 'lokal integriert';
        if (data.mqtt?.used) source += ' (Leistung aus MQTT)';

        const values = {
            'site.id': data.siteId,
            'site.name': data.siteName,
            'power.solar': data.power?.solar,
            'power.home': data.power?.home,
            'power.gridImport': data.power?.gridImport,
            'power.gridExport': data.power?.gridExport,
            'power.batteryCharge': data.power?.batteryCharge,
            'power.batteryDischarge': data.power?.batteryDischarge,
            'power.pv1': data.pv?.pv1?.power,
            'power.pv2': data.pv?.pv2?.power,
            'power.pv3': data.pv?.pv3?.power,
            'power.pv4': data.pv?.pv4?.power,
            'pv.channelCount': ['pv1', 'pv2', 'pv3', 'pv4'].filter(key => Number(data.pv?.[key]?.power) > 0).length,
            'temperature.device': data.temperature?.device,
            'temperature.inverter': data.temperature?.inverter,
            'temperature.ambient': data.temperature?.ambient,
            'battery.soc': data.battery?.soc,
            'battery.temperature': data.battery?.temperature,
            'battery.moduleCount': data.battery?.moduleCount,
            'battery.expansionCount': data.battery?.expansionCount,
            'energy.source': source,
            'energy.today.solar': energyValues.solar.value,
            'energy.today.gridImport': energyValues.gridImport.value,
            'energy.today.gridExport': energyValues.gridExport.value,
            'energy.today.home': energyValues.home.value,
            'energy.today.batteryCharge': energyValues.batteryCharge.value,
            'energy.today.batteryDischarge': energyValues.batteryDischarge.value,
            'energy.today.pv1': energyValues.pv1.value,
            'energy.today.pv2': energyValues.pv2.value,
            'energy.today.pv3': energyValues.pv3.value,
            'energy.today.pv4': energyValues.pv4.value
        };

        for (const [id, value] of Object.entries(values)) {
            if (value !== null && value !== undefined && value !== '') await this.setStateAsync(id, value, true);
        }

        const modules = Array.isArray(data.battery?.modules) ? data.battery.modules : [];
        for (const module of modules) {
            const index = Number(module?.index);
            if (!Number.isInteger(index) || index < 1 || index > 8) continue;
            const moduleValues = {
                [`battery.modules.${index}.name`]: module.name,
                [`battery.modules.${index}.soc`]: module.soc,
                [`battery.modules.${index}.temperature`]: module.temperature,
                [`battery.modules.${index}.status`]: module.status
            };
            for (const [id, value] of Object.entries(moduleValues)) {
                if (value !== null && value !== undefined && value !== '') await this.setStateAsync(id, value, true);
            }
        }

        if (this.config.debugRaw && data.raw) await this.setStateAsync('site.rawJson', JSON.stringify(data.raw), true);
    }


    siteKey(site) {
        const siteId = String(site?.siteId || '').trim();
        if (this.siteKeyById.has(siteId)) return this.siteKeyById.get(siteId);

        let key = siteId.replace(/[^A-Fa-f0-9]/g, '').slice(0, 8).toLowerCase();

        if (!key) {
            key = `site${this.siteKeyById.size + 1}`;
        }

        const used = new Set(this.siteKeyById.values());
        if (used.has(key)) {
            const suffix = siteId.replace(/[^A-Za-z0-9]/g, '').slice(8, 12).toLowerCase();
            key = `${key}_${suffix || this.siteKeyById.size + 1}`;
        }

        this.siteKeyById.set(siteId, key);
        return key;
    }

    async ensureDynamicState(id, name, type, role, unit = '', options = {}) {
        await this.extendObjectAsync(id, {
            type: 'state',
            common: {
                name,
                type,
                role,
                read: options.read !== false,
                write: options.write === true,
                ...(unit ? { unit } : {}),
                ...(Number.isFinite(options.min) ? { min: options.min } : {}),
                ...(Number.isFinite(options.max) ? { max: options.max } : {}),
                ...(Number.isFinite(options.step) ? { step: options.step } : {})
            },
            native: options.native || {}
        });
    }

    deviceKey(device, index) {
        const serial = String(device?.serial || '').replace(/[^A-Za-z0-9]/g, '');
        return serial ? serial.slice(-12) : `device${index + 1}`;
    }

    evaluateSiteDiagnosis(site, source) {
        const devices = Array.isArray(site?.devices?.all) ? site.devices.all : [];
        const bank = site?.devices?.solarbank || {};
        const meter = site?.devices?.smartmeter || {};
        const mqttConnected = site?.mqtt?.connected === true;
        const bankOnline = bank?.online === true;
        const meterOnline = meter?.online === true;
        const offlineDevices = devices.filter(device => device?.online === false);
        const deviceTypeSummary = this.summarizeDeviceTypes(devices);
        const unknownDevices = devices.filter(device => !this.classifyDeviceType(device).recognized);
        const soc = Number(site?.battery?.soc);
        const batteryTemperature = Number(site?.battery?.temperature);

        const warnings = [];
        const recommendations = [];

        if (!mqttConnected) {
            warnings.push({
                code: 'mqtt_disconnected',
                severity: 'warning',
                title: 'MQTT getrennt',
                detail: 'Livewerte werden aktuell nicht über MQTT empfangen.'
            });
            recommendations.push('MQTT-Verbindung, Broker und Zugangsdaten prüfen.');
        }

        if (!bankOnline) {
            warnings.push({
                code: 'solarbank_offline',
                severity: 'error',
                title: 'Solarbank offline',
                detail: bank?.name || bank?.model || 'Die Solarbank meldet keinen Online-Status.'
            });
            recommendations.push('Solarbank, WLAN und Internetverbindung prüfen.');
        }

        if (!meterOnline) {
            warnings.push({
                code: 'smartmeter_offline',
                severity: 'error',
                title: 'Smart Meter offline',
                detail: meter?.name || meter?.model || 'Der Smart Meter meldet keinen Online-Status.'
            });
            recommendations.push('Smart Meter, Stromversorgung und Netzwerk prüfen.');
        }

        for (const device of offlineDevices) {
            if (device === bank || device === meter) continue;
            warnings.push({
                code: `device_offline_${String(device?.serial || device?.name || 'unknown')}`,
                severity: 'error',
                title: 'Gerät offline',
                detail: `${device?.name || device?.type || 'Unbekanntes Gerät'} (${device?.model || '-'})`
            });
        }

        for (const device of unknownDevices) {
            const classification = this.classifyDeviceType(device);
            warnings.push({
                code: `unknown_device_type_${String(device?.serial || device?.name || classification.rawType)}`,
                severity: 'warning',
                title: 'Neuer oder unbekannter Gerätetyp',
                detail: `${device?.name || 'Unbenannt'} · Typ=${classification.rawType} · Modell=${device?.model || '-'}`
            });
        }

        if (unknownDevices.length > 0) {
            recommendations.push('Unbekannte Gerätetypen im Datenpunkt devices.inventoryHtml prüfen.');
        }

        if (Number.isFinite(soc) && soc <= 15) {
            warnings.push({
                code: 'battery_soc_critical',
                severity: 'error',
                title: 'Akkustand kritisch',
                detail: `${Math.round(soc)} %`
            });
            recommendations.push('Verbrauch reduzieren oder Netzladen prüfen.');
        } else if (Number.isFinite(soc) && soc <= 25) {
            warnings.push({
                code: 'battery_soc_low',
                severity: 'warning',
                title: 'Akkustand niedrig',
                detail: `${Math.round(soc)} %`
            });
        }

        if (Number.isFinite(batteryTemperature) && batteryTemperature >= 50) {
            warnings.push({
                code: 'battery_temperature_high',
                severity: 'error',
                title: 'Batterietemperatur hoch',
                detail: `${batteryTemperature.toFixed(1)} °C`
            });
            recommendations.push('Aufstellort, Belüftung und direkte Sonneneinstrahlung prüfen.');
        } else if (Number.isFinite(batteryTemperature) && batteryTemperature >= 45) {
            warnings.push({
                code: 'battery_temperature_elevated',
                severity: 'warning',
                title: 'Batterietemperatur erhöht',
                detail: `${batteryTemperature.toFixed(1)} °C`
            });
        }

        const hasError = warnings.some(item => item.severity === 'error');
        const hasWarning = warnings.some(item => item.severity === 'warning');
        const severity = hasError ? 'error' : hasWarning ? 'warning' : 'ok';
        const overallStatus =
            severity === 'error' ? 'Störung' :
            severity === 'warning' ? 'Warnung' :
            'Alles OK';

        return {
            overallStatus,
            severity,
            mqtt: mqttConnected ? 'verbunden' : 'getrennt',
            solarbank: bankOnline ? 'online' : 'offline',
            smartMeter: meterOnline ? 'online' : 'offline',
            knownDeviceCount: deviceTypeSummary.known,
            unknownDeviceCount: deviceTypeSummary.unknown,
            deviceTypes: deviceTypeSummary.types,
            dataSource: source,
            warningCount: warnings.length,
            warnings,
            recommendation: recommendations.length
                ? [...new Set(recommendations)].join(' ')
                : 'Keine Maßnahmen erforderlich.',
            updatedAt: new Date().toISOString()
        };
    }

    buildSiteDiagnosis(site, source) {
        const diagnosis = this.evaluateSiteDiagnosis(site, source);
        const warningLines = diagnosis.warnings.length
            ? diagnosis.warnings.map(item =>
                `${item.severity === 'error' ? '🔴' : '🟡'} ${item.title}: ${item.detail}`
            )
            : ['🟢 Keine Warnungen'];

        return [
            `Site: ${site?.siteName || site?.siteId || '-'}`,
            `Gesamtstatus: ${diagnosis.overallStatus}`,
            `Datenquelle: ${diagnosis.dataSource}`,
            `MQTT: ${diagnosis.mqtt}`,
            `Solarbank: ${diagnosis.solarbank}`,
            `Smart Meter: ${diagnosis.smartMeter}`,
            ...warningLines,
            `Empfehlung: ${diagnosis.recommendation}`,
            `Aktualisiert: ${diagnosis.updatedAt}`
        ].join('\n');
    }

    classifyDeviceType(device) {
        const rawType = String(device?.type || '').trim().toLowerCase();
        const model = String(device?.model || device?.device_pn || '').trim().toLowerCase();
        const name = String(device?.name || '').trim().toLowerCase();
        const text = `${rawType} ${model} ${name}`;

        const rules = [
            { key: 'solarbank', label: 'Solarbank', patterns: ['solarbank', 'a17c', 'ae10'] },
            { key: 'smartmeter', label: 'Smart Meter', patterns: ['smartmeter', 'smart meter', 'a17x', 'ae1x'] },
            { key: 'smartplug', label: 'Smart Plug', patterns: ['smartplug', 'smart plug', 'plug'] },
            { key: 'evcharger', label: 'EV-Charger', patterns: ['evcharger', 'ev charger', 'charger'] },
            { key: 'inverter', label: 'Wechselrichter', patterns: ['inverter', 'wechselrichter'] },
            { key: 'powerpanel', label: 'Power Panel', patterns: ['powerpanel', 'power panel'] },
            { key: 'generator', label: 'Generator', patterns: ['generator', 'solargenerator'] },
            { key: 'cooler', label: 'Kühlbox', patterns: ['cooler', 'everfrost'] },
            { key: 'balcony_power', label: 'Balkonkraftwerk', patterns: ['balcony', 'mi80', 'microinverter'] },
            { key: 'battery', label: 'Batterie', patterns: ['battery', 'expansion battery', 'zusatzakku'] }
        ];

        for (const rule of rules) {
            if (rule.patterns.some(pattern => text.includes(pattern))) {
                return {
                    key: rule.key,
                    label: rule.label,
                    rawType: rawType || 'unknown',
                    recognized: true
                };
            }
        }

        const fallback = rawType
            .replace(/[^a-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '') || 'unknown';

        return {
            key: fallback === 'unknown' ? 'unknown' : `other_${fallback}`,
            label: rawType || 'Unbekannt',
            rawType: rawType || 'unknown',
            recognized: false
        };
    }

    deviceTypeKey(device) {
        return this.classifyDeviceType(device).key;
    }

    summarizeDeviceTypes(devices) {
        const summary = {};
        let known = 0;
        let unknown = 0;

        for (const device of Array.isArray(devices) ? devices : []) {
            const classification = this.classifyDeviceType(device);
            if (!summary[classification.key]) {
                summary[classification.key] = {
                    key: classification.key,
                    label: classification.label,
                    count: 0,
                    online: 0,
                    offline: 0,
                    recognized: classification.recognized
                };
            }

            const item = summary[classification.key];
            item.count += 1;
            if (device?.online === true) item.online += 1;
            if (device?.online === false) item.offline += 1;

            if (classification.recognized) known += 1;
            else unknown += 1;
        }

        return {
            known,
            unknown,
            types: Object.values(summary).sort((a, b) =>
                a.label.localeCompare(b.label, 'de')
            )
        };
    }

    buildDeviceInventoryHtml(site) {
        const devices = Array.isArray(site?.devices?.all) ? site.devices.all : [];
        const summary = this.summarizeDeviceTypes(devices);

        const typeCards = summary.types.map(type => `
<div class="sdi-type ${type.recognized ? 'known' : 'unknown'}">
    <div class="sdi-type-title">${this.escapeHtml(type.label)}</div>
    <div class="sdi-type-count">${type.count}</div>
    <div class="sdi-type-meta">${type.online} online · ${type.offline} offline</div>
</div>`).join('');

        const rows = devices.map((device, index) => {
            const classification = this.classifyDeviceType(device);
            return `
<tr>
    <td><span class="sdi-dot ${device?.online === true ? 'ok' : 'bad'}"></span></td>
    <td>${this.escapeHtml(classification.label)}</td>
    <td>${this.escapeHtml(device?.name || '-')}</td>
    <td>${this.escapeHtml(device?.model || '-')}</td>
    <td>${this.escapeHtml(device?.firmware || '-')}</td>
    <td>${this.escapeHtml(this.deviceKey(device, index))}</td>
</tr>`;
        }).join('');

        return `
<style>
.solix-device-inventory{
    font-family:Arial,sans-serif;
    color:#fff;
    background:linear-gradient(145deg,#07111d,#0e1b29);
    padding:18px;
    border-radius:16px;
    border:1px solid rgba(255,255,255,.08);
    box-sizing:border-box
}
.solix-device-inventory *{box-sizing:border-box}
.sdi-head{display:flex;justify-content:space-between;gap:14px;align-items:flex-start;margin-bottom:14px}
.sdi-title{font-size:27px;font-weight:900}
.sdi-subtitle{font-size:14px;color:#aeb8c5;margin-top:4px}
.sdi-summary{font-size:15px;color:#aeb8c5;text-align:right}
.sdi-types{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:9px;margin-bottom:14px}
.sdi-type{padding:12px;border-radius:11px;background:rgba(255,255,255,.04);border:1px solid}
.sdi-type.known{border-color:#1a8e43}.sdi-type.unknown{border-color:#c58b18}
.sdi-type-title{font-size:14px;font-weight:800}
.sdi-type-count{font-size:27px;font-weight:900;margin-top:5px}
.sdi-type-meta{font-size:12px;color:#aeb8c5;margin-top:3px}
.solix-device-inventory table{width:100%;border-collapse:collapse;font-size:13px}
.solix-device-inventory th,.solix-device-inventory td{padding:8px;border-bottom:1px solid rgba(255,255,255,.08);text-align:left}
.solix-device-inventory th{color:#aeb8c5}
.sdi-dot{display:inline-block;width:10px;height:10px;border-radius:50%}
.sdi-dot.ok{background:#52d273}.sdi-dot.bad{background:#ff6b6b}
@media(max-width:700px){.sdi-head{flex-direction:column}.sdi-summary{text-align:left}}
</style>
<div class="solix-device-inventory">
    <div class="sdi-head">
        <div>
            <div class="sdi-title">Geräteübersicht ${this.escapeHtml(site?.siteName || '')}</div>
            <div class="sdi-subtitle">${this.escapeHtml(site?.siteId || '-')}</div>
        </div>
        <div class="sdi-summary">
            ${devices.length} Geräte · ${summary.known} erkannt · ${summary.unknown} unbekannt
        </div>
    </div>
    <div class="sdi-types">${typeCards || '<div class="sdi-type unknown">Keine Geräte erkannt</div>'}</div>
    <table>
        <thead><tr><th>Status</th><th>Typ</th><th>Name</th><th>Modell</th><th>Firmware</th><th>Schlüssel</th></tr></thead>
        <tbody>${rows}</tbody>
    </table>
</div>`;
    }

    async ensureDeviceObjects(root, device, index) {
        const key = this.deviceKey(device, index);
        const classification = this.classifyDeviceType(device);
        const typeKey = classification.key;
        const typeRoot = `${root}.devices.${typeKey}`;
        const base = `${typeRoot}.${key}`;

        await this.extendObjectAsync(`${root}.devices`, {
            type: 'channel',
            common: { name: 'Geräte' },
            native: {}
        });
        await this.extendObjectAsync(typeRoot, {
            type: 'channel',
            common: { name: typeKey },
            native: {}
        });
        await this.extendObjectAsync(base, {
            type: 'channel',
            common: { name: device?.name || `${device?.type || 'Gerät'} ${key}` },
            native: {}
        });

        const defs = {
            [`${base}.serial`]: ['Seriennummer', 'string', 'text'],
            [`${base}.category`]: ['Gerätekategorie', 'string', 'text'],
            [`${base}.categoryLabel`]: ['Gerätekategorie Bezeichnung', 'string', 'text'],
            [`${base}.recognized`]: ['Gerätetyp erkannt', 'boolean', 'indicator'],
            [`${base}.rawType`]: ['Original-Gerätetyp', 'string', 'text'],
            [`${base}.type`]: ['Gerätetyp', 'string', 'text'],
            [`${base}.name`]: ['Gerätename', 'string', 'text'],
            [`${base}.model`]: ['Modell', 'string', 'text'],
            [`${base}.generation`]: ['Generation', 'number', 'value'],
            [`${base}.online`]: ['Online', 'boolean', 'indicator.reachable'],
            [`${base}.firmware`]: ['Firmware', 'string', 'text'],
            [`${base}.status`]: ['Status', 'string', 'text']
        };

        for (const [id, [name, type, role]] of Object.entries(defs)) {
            await this.ensureDynamicState(id, name, type, role);
        }

        const values = {
            [`${base}.serial`]: device?.serial,
            [`${base}.category`]: classification.key,
            [`${base}.categoryLabel`]: classification.label,
            [`${base}.recognized`]: classification.recognized,
            [`${base}.rawType`]: classification.rawType,
            [`${base}.type`]: device?.type,
            [`${base}.name`]: device?.name,
            [`${base}.model`]: device?.model,
            [`${base}.generation`]: device?.generation,
            [`${base}.online`]: device?.online,
            [`${base}.firmware`]: device?.firmware,
            [`${base}.status`]: device?.status
        };

        for (const [id, value] of Object.entries(values)) {
            if (value !== null && value !== undefined && value !== '') {
                await this.setStateAsync(id, value, true);
            }
        }
    }

    escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    buildSiteDiagnosisHtml(site, source) {
        const diagnosis = this.evaluateSiteDiagnosis(site, source);
        const devices = Array.isArray(site?.devices?.all) ? site.devices.all : [];

        const warningCards = diagnosis.warnings.length
            ? diagnosis.warnings.map(item => `
<div class="sd-warning ${item.severity}">
    <div class="sd-warning-title">${item.severity === 'error' ? '🔴' : '🟡'} ${this.escapeHtml(item.title)}</div>
    <div class="sd-warning-detail">${this.escapeHtml(item.detail)}</div>
</div>`).join('')
            : `
<div class="sd-warning ok">
    <div class="sd-warning-title">🟢 Keine Warnungen</div>
    <div class="sd-warning-detail">Alle überwachten Komponenten melden einen normalen Zustand.</div>
</div>`;

        const deviceRows = devices.map(device => `
<tr>
    <td><span class="sd-dot ${device?.online === true ? 'ok' : 'bad'}"></span></td>
    <td>${this.escapeHtml(device?.type || '-')}</td>
    <td>${this.escapeHtml(device?.name || '-')}</td>
    <td>${this.escapeHtml(device?.model || '-')}</td>
    <td>${this.escapeHtml(device?.firmware || '-')}</td>
</tr>`).join('');

        return `
<style>
.solix-diagnosis{
    font-family:Arial,sans-serif;
    color:#fff;
    background:linear-gradient(145deg,#07111d,#0e1b29);
    padding:18px;
    border-radius:16px;
    border:1px solid rgba(255,255,255,.08);
    box-sizing:border-box
}
.solix-diagnosis *{box-sizing:border-box}
.sd-head{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;margin-bottom:15px}
.sd-title{font-size:27px;font-weight:900}
.sd-subtitle{font-size:14px;color:#aeb8c5;margin-top:4px}
.sd-status{padding:9px 14px;border-radius:10px;font-size:17px;font-weight:900}
.sd-status.ok{color:#52d273;border:1px solid #1a8e43;background:rgba(0,120,45,.14)}
.sd-status.warning{color:#ffbb33;border:1px solid #c58b18;background:rgba(180,120,0,.13)}
.sd-status.error{color:#ff6b6b;border:1px solid #c04444;background:rgba(170,40,40,.13)}
.sd-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:14px}
.sd-card{padding:12px;border-radius:11px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08)}
.sd-label{font-size:12px;color:#9eabb8}
.sd-value{font-size:18px;font-weight:800;margin-top:4px}
.sd-warnings{display:grid;gap:8px;margin-bottom:14px}
.sd-warning{padding:11px 13px;border-radius:10px;border:1px solid}
.sd-warning.ok{border-color:#1a8e43;background:rgba(0,120,45,.10)}
.sd-warning.warning{border-color:#c58b18;background:rgba(180,120,0,.10)}
.sd-warning.error{border-color:#c04444;background:rgba(170,40,40,.10)}
.sd-warning-title{font-size:15px;font-weight:900}
.sd-warning-detail{font-size:13px;color:#c1cad4;margin-top:4px}
.sd-recommendation{padding:12px;border-radius:10px;background:rgba(50,164,255,.08);border:1px solid #178fd6;margin-bottom:14px}
.sd-recommendation-title{color:#32a4ff;font-weight:900;margin-bottom:5px}
.solix-diagnosis table{width:100%;border-collapse:collapse;font-size:13px}
.solix-diagnosis th,.solix-diagnosis td{padding:8px;border-bottom:1px solid rgba(255,255,255,.08);text-align:left}
.solix-diagnosis th{color:#aeb8c5}
.sd-dot{display:inline-block;width:10px;height:10px;border-radius:50%}
.sd-dot.ok{background:#52d273}.sd-dot.bad{background:#ff6b6b}
.sd-footer{margin-top:10px;color:#9eabb8;font-size:12px;text-align:right}
@media(max-width:700px){.sd-grid{grid-template-columns:1fr}.sd-head{flex-direction:column}}
</style>
<div class="solix-diagnosis">
    <div class="sd-head">
        <div>
            <div class="sd-title">Diagnose ${this.escapeHtml(site?.siteName || '')}</div>
            <div class="sd-subtitle">${this.escapeHtml(site?.siteId || '-')}</div>
        </div>
        <div class="sd-status ${diagnosis.severity}">${this.escapeHtml(diagnosis.overallStatus)}</div>
    </div>

    <div class="sd-grid">
        <div class="sd-card"><div class="sd-label">MQTT</div><div class="sd-value">${this.escapeHtml(diagnosis.mqtt)}</div></div>
        <div class="sd-card"><div class="sd-label">Solarbank</div><div class="sd-value">${this.escapeHtml(diagnosis.solarbank)}</div></div>
        <div class="sd-card"><div class="sd-label">Smart Meter</div><div class="sd-value">${this.escapeHtml(diagnosis.smartMeter)}</div></div>
        <div class="sd-card"><div class="sd-label">Datenquelle</div><div class="sd-value">${this.escapeHtml(diagnosis.dataSource)}</div></div>
        <div class="sd-card"><div class="sd-label">Warnungen</div><div class="sd-value">${diagnosis.warningCount}</div></div>
        <div class="sd-card"><div class="sd-label">Geräte</div><div class="sd-value">${devices.length}</div></div>
    </div>

    <div class="sd-warnings">${warningCards}</div>

    <div class="sd-recommendation">
        <div class="sd-recommendation-title">Empfehlung</div>
        <div>${this.escapeHtml(diagnosis.recommendation)}</div>
    </div>

    <table>
        <thead><tr><th>Status</th><th>Typ</th><th>Name</th><th>Modell</th><th>Firmware</th></tr></thead>
        <tbody>${deviceRows}</tbody>
    </table>

    <div class="sd-footer">Aktualisiert: ${this.escapeHtml(new Date(diagnosis.updatedAt).toLocaleString('de-DE'))}</div>
</div>`;
    }

    buildSiteWidgetHtml(site) {
        const devices = Array.isArray(site?.devices?.all) ? site.devices.all : [];
        const bank = site?.devices?.solarbank || {};
        const meter = site?.devices?.smartmeter || {};
        const n = value => Number.isFinite(Number(value)) ? Number(value) : 0;
        const watts = value => `${Math.round(n(value))} W`;
        const temp = value => Number.isFinite(Number(value)) ? `${Number(value).toFixed(1)} °C` : '–';
        const onlineDevices = devices.filter(device => device?.online === true).length;
        const offlineDevices = devices.filter(device => device?.online === false).length;
        const solar = n(site?.power?.solar);
        const home = n(site?.power?.home);
        const gridImport = n(site?.power?.gridImport);
        const gridExport = n(site?.power?.gridExport);
        const charge = n(site?.power?.batteryCharge);
        const discharge = n(site?.power?.batteryDischarge);
        const soc = Math.max(0, Math.min(100, n(site?.battery?.soc)));
        const batteryTemp = n(site?.battery?.temperature);
        const mqttConnected = site?.mqtt?.connected === true;
        const bankOnline = bank?.online === true;
        const meterOnline = meter?.online === true;
        const batteryMode = charge > 0 ? 'Lädt' : discharge > 0 ? 'Entlädt' : 'Bereit';
        const batteryPower = charge > 0 ? charge : discharge > 0 ? discharge : 0;
        const batteryArrow = charge > 0 ? '↓' : discharge > 0 ? '↑' : '•';
        const batteryClass = charge > 0 ? 'charge' : discharge > 0 ? 'discharge' : 'idle';
        const gridLabel = gridImport > 0 ? 'Netzbezug' : gridExport > 0 ? 'Einspeisung' : 'Netz';
        const gridPower = Math.max(gridImport, gridExport);
        const gridArrow = gridImport > 0 ? '←' : gridExport > 0 ? '→' : '•';
        const gridClass = gridImport > 0 ? 'import' : gridExport > 0 ? 'export' : 'idle';
        const warnings=[];
        if(!mqttConnected) warnings.push('MQTT getrennt');
        if(!bankOnline) warnings.push('Solarbank offline');
        if(!meterOnline) warnings.push('Smart Meter offline');
        if(offlineDevices>0) warnings.push(`${offlineDevices} Gerät(e) offline`);
        if(soc<=15) warnings.push('Akkustand kritisch'); else if(soc<=25) warnings.push('Akkustand niedrig');
        if(batteryTemp>=50) warnings.push('Batterietemperatur hoch'); else if(batteryTemp>=45) warnings.push('Batterietemperatur erhöht');
        const healthClass=warnings.some(x=>x.includes('offline')||x.includes('kritisch')||x.includes('hoch'))?'bad':warnings.length?'warn':'good';
        const healthText=warnings.length?warnings.join(' · '):'Alles OK';
        const updated=new Date().toLocaleString('de-DE');
        return `
<style>
.solix-live{font-family:Arial,sans-serif;color:#fff;background:linear-gradient(145deg,#07111d,#0e1b29);padding:18px;border-radius:18px;box-sizing:border-box;border:1px solid rgba(255,255,255,.08);box-shadow:0 12px 28px rgba(0,0,0,.35)}
.solix-live *{box-sizing:border-box}.sl-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:14px}.sl-title-wrap{display:flex;align-items:center;gap:12px}.sl-logo{width:48px;height:48px;border-radius:12px;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.06);font-size:29px}.sl-title{font-size:30px;font-weight:900;line-height:1}.sl-subtitle{font-size:15px;color:#bdc7d3;margin-top:6px}.sl-health{padding:8px 12px;border-radius:10px;font-size:15px;font-weight:900}.sl-health.good{color:#52d273;border:1px solid #1a8e43;background:rgba(0,120,45,.14)}.sl-health.warn{color:#ffbb33;border:1px solid #c58b18;background:rgba(180,120,0,.13)}.sl-health.bad{color:#ff6b6b;border:1px solid #c04444;background:rgba(170,40,40,.13)}
.sl-flow{display:grid;grid-template-columns:minmax(185px,1fr) 64px minmax(230px,1.16fr) 64px minmax(185px,1fr);grid-template-rows:170px 30px 138px;gap:8px;align-items:center}.sl-card{height:100%;border-radius:14px;padding:13px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.11)}.sl-card.solar{grid-column:1;grid-row:1;border-color:#e7bd00}.sl-card.home{grid-column:3;grid-row:1;border-color:#178fd6}.sl-card.grid{grid-column:5;grid-row:1}.sl-card.grid.import{border-color:#e96f00}.sl-card.grid.export{border-color:#1eaa55}.sl-card.battery{grid-column:2/5;grid-row:3;justify-self:center;width:min(460px,88%);display:grid;grid-template-columns:78px minmax(0,1fr);gap:16px;text-align:left;padding:14px 18px;align-items:center;overflow:hidden}.sl-icon{font-size:44px;margin-bottom:5px}.sl-name{font-size:19px;font-weight:900}.sl-value{font-size:36px;font-weight:900;line-height:1.05;margin-top:6px}.sl-card.solar .sl-value{color:#ffc928}.sl-card.home .sl-value{color:#3299ff}.sl-card.grid.import .sl-value{color:#ff7c16}.sl-card.grid.export .sl-value{color:#52d273}.sl-card.battery.charge .sl-battery-value{color:#52d273}.sl-card.battery.discharge .sl-battery-value{color:#70d63d}.sl-secondary{font-size:14px;color:#b9c3cf;margin-top:5px}
.sl-arrow{display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:38px;font-weight:900;line-height:1}.sl-arrow small{font-size:14px;margin-top:7px;white-space:nowrap}.sl-arrow.solar{grid-column:2;grid-row:1;color:#42dc4c}.sl-arrow.grid{grid-column:4;grid-row:1;color:#ff8a18}.sl-arrow.battery{grid-column:3;grid-row:2;color:#61d938;font-size:28px}.sl-battery-icon{display:flex;align-items:center;justify-content:center;align-self:center;width:78px}.sl-battery-shell{position:relative;width:58px;height:96px;padding:6px;border:4px solid #d7dde3;border-radius:8px;background:linear-gradient(90deg,#6e747a,#f0f2f4 18%,#9ca2a8 45%,#eceff1 72%,#676d73);box-shadow:inset 0 0 0 2px #30363c,0 4px 12px rgba(0,0,0,.35)}.sl-battery-shell:before{content:'';position:absolute;top:-10px;left:17px;width:18px;height:8px;border:3px solid #cfd4d8;border-bottom:0;border-radius:4px 4px 0 0;background:#8d9398}.sl-battery-inner{width:100%;height:100%;padding:3px;display:flex;flex-direction:column-reverse;gap:3px;border-radius:3px;background:#10171e}.sl-battery-segment{flex:1;border-radius:2px;background:linear-gradient(90deg,#2fae18,#8bf34a 48%,#42c521);box-shadow:inset 0 0 5px rgba(255,255,255,.45),0 0 5px rgba(72,220,45,.28)}.sl-battery-segment.empty{background:#162029;box-shadow:none}.sl-battery-content{min-width:0;width:100%;overflow:hidden}.sl-battery-name{font-size:19px;font-weight:900;white-space:nowrap}.sl-battery-value{font-size:29px;font-weight:900;margin-top:4px;white-space:nowrap}.sl-bar{height:16px;border:2px solid #dce5ee;border-radius:8px;padding:2px;background:rgba(0,0,0,.35);margin-top:8px;width:100%;max-width:100%;overflow:hidden}.sl-bar-fill{height:100%;border-radius:4px;min-width:2px;max-width:100%}
.sl-status{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px;margin-top:24px}.sl-status-card{padding:10px 12px;border:1px solid rgba(255,255,255,.1);border-radius:10px;background:rgba(255,255,255,.025)}.sl-status-line{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:900}.sl-dot{width:10px;height:10px;border-radius:50%}.sl-dot.good{background:#43d15c;box-shadow:0 0 9px rgba(67,209,92,.5)}.sl-dot.bad{background:#ff6262}.sl-status-sub{font-size:12px;color:#b5bfcb;margin-top:4px;margin-left:18px}.sl-footer{display:grid;grid-template-columns:1fr auto 1fr;gap:10px;margin-top:10px;padding-top:9px;border-top:1px solid rgba(255,255,255,.08);font-size:12px;color:#aeb8c5}.sl-footer span:nth-child(2){text-align:center}.sl-footer span:last-child{text-align:right}
@media(max-width:720px){.sl-flow{grid-template-columns:1fr;grid-template-rows:auto}.sl-card.solar,.sl-card.home,.sl-card.grid,.sl-card.battery,.sl-arrow.solar,.sl-arrow.grid,.sl-arrow.battery{grid-column:1;grid-row:auto;width:100%}.sl-arrow.solar,.sl-arrow.grid{transform:rotate(90deg)}.sl-status{grid-template-columns:1fr}.sl-footer{grid-template-columns:1fr}.sl-footer span,.sl-footer span:nth-child(2),.sl-footer span:last-child{text-align:left}}
</style>
<div class="solix-live">
<div class="sl-head"><div class="sl-title-wrap"><div class="sl-logo">☀️</div><div><div class="sl-title">${this.escapeHtml(site?.siteName||'Anker SOLIX')}</div><div class="sl-subtitle">${this.escapeHtml(bank?.name||'Solarbank')} · ${this.escapeHtml(bank?.model||'–')}</div></div></div><div class="sl-health ${healthClass}">${this.escapeHtml(healthText)}</div></div>
<div class="sl-flow">
<div class="sl-card solar"><div class="sl-icon">☀️</div><div class="sl-name">SOLAR</div><div class="sl-value">${watts(solar)}</div></div>
<div class="sl-arrow solar">→<small>${watts(solar)}</small></div>
<div class="sl-card home"><div class="sl-icon">🏠</div><div class="sl-name">HAUSVERBRAUCH</div><div class="sl-value">${watts(home)}</div><div class="sl-secondary">Jetzt</div></div>
<div class="sl-arrow grid">${gridArrow}<small>${watts(gridPower)}</small></div>
<div class="sl-card grid ${gridClass}"><div class="sl-icon">⚡</div><div class="sl-name">${gridLabel.toUpperCase()}</div><div class="sl-value">${watts(gridPower)}</div></div>
<div class="sl-arrow battery">${batteryArrow}</div>
<div class="sl-card battery ${batteryClass}">
<div class="sl-battery-icon">
    <div class="sl-battery-shell">
        <div class="sl-battery-inner">
            <span class="sl-battery-segment ${soc < 1 ? 'empty' : ''}"></span>
            <span class="sl-battery-segment ${soc < 26 ? 'empty' : ''}"></span>
            <span class="sl-battery-segment ${soc < 51 ? 'empty' : ''}"></span>
            <span class="sl-battery-segment ${soc < 76 ? 'empty' : ''}"></span>
        </div>
    </div>
</div><div class="sl-battery-content"><div class="sl-battery-name">AKKU · ${batteryMode.toUpperCase()}</div><div class="sl-battery-value">${soc.toFixed(0)} % · ${watts(batteryPower)}</div><div class="sl-secondary">${temp(batteryTemp)}</div><div class="sl-bar"><div class="sl-bar-fill" style="width:${soc}%;background:${soc>=60?'#4bd14e':soc>=25?'#ffbb33':'#ff5b5b'}"></div></div></div></div>
</div>
<div class="sl-status"><div class="sl-status-card"><div class="sl-status-line"><span class="sl-dot ${mqttConnected?'good':'bad'}"></span>MQTT ${mqttConnected?'VERBUNDEN':'GETRENNT'}</div><div class="sl-status-sub">${site?.mqtt?.used?'MQTT-Livewerte':'Cloud / lokal'}</div></div><div class="sl-status-card"><div class="sl-status-line"><span class="sl-dot ${bankOnline?'good':'bad'}"></span>SOLARBANK ${bankOnline?'ONLINE':'OFFLINE'}</div><div class="sl-status-sub">Firmware ${this.escapeHtml(bank?.firmware||'–')}</div></div><div class="sl-status-card"><div class="sl-status-line"><span class="sl-dot ${meterOnline?'good':'bad'}"></span>SMART METER ${meterOnline?'ONLINE':'OFFLINE'}</div><div class="sl-status-sub">Firmware ${this.escapeHtml(meter?.firmware||'–')}</div></div></div>
<div class="sl-footer"><span>Geräte: ${onlineDevices}/${devices.length} online${offlineDevices?` · ${offlineDevices} offline`:''}</span><span>Site-ID: ${this.escapeHtml(site?.siteId||'–')}</span><span>Aktualisiert: ${this.escapeHtml(updated)}</span></div>
</div>`;
    }

    buildSettingsWidgetHtml(site) {
        const settings = site?.settings || {};
        const power = value => Number.isFinite(Number(value)) ? `${Math.round(Number(value))} W` : '–';
        const percent = value => Number.isFinite(Number(value)) ? `${Math.round(Number(value))} %` : '–';
        const stateText = value => value === true ? 'aktiv' : value === false ? 'inaktiv' : '–';
        const exportText = value => value === true ? 'deaktiviert' : value === false ? 'aktiv' : '–';
        const tile=(icon,titleLines,value,note,cls)=>`<div class="ss-tile ${cls}"><div class="ss-tile-icon">${icon}</div><div class="ss-tile-title">${titleLines.map(line=>`<span>${this.escapeHtml(line)}</span>`).join('')}</div><div class="ss-tile-value">${this.escapeHtml(String(value))}</div><div class="ss-tile-note">${this.escapeHtml(note)}</div></div>`;
        const powerTiles=[tile('⚡',['AUSGANGS-','LEISTUNG'],power(settings.appOutputPower),'Max. Leistung','orange'),tile('🏠',['HAUSLAST-','ZIELWERT'],power(settings.homeLoadPreset),'Grundlast','orange')].join('');
        const batteryTiles=[tile('🔋',['LADEGRENZE','OBEN'],percent(settings.chargeUpperLimit),'Max. SOC','green'),tile('🔋',['ENTLADEGRENZE','UNTEN'],percent(settings.dischargeLowerLimit),'Min. SOC','green')].join('');
        const gridTiles=[tile('🔌',['NETZLADEN'],stateText(settings.gridChargingActive),'Lädt nicht aus dem Netz','blue'),tile('↻',['NETZEIN-','SPEISUNG'],exportText(settings.gridExportDisabled),'Keine Einspeisung ins Netz','blue'),tile('🔌',['AC-EINGANGS-','GRENZE'],power(settings.acInputLimit),'Max. Aufnahme vom Netz','blue')].join('');
        return `
<style>
.solix-settings{font-family:Arial,sans-serif;color:#fff;background:linear-gradient(145deg,#07111d,#0e1b29);padding:16px;border-radius:18px;box-sizing:border-box;border:1px solid rgba(255,255,255,.08);box-shadow:0 12px 28px rgba(0,0,0,.35)}.solix-settings *{box-sizing:border-box}.ss-head{display:flex;align-items:center;gap:10px;margin-bottom:11px}.ss-head-icon{font-size:26px}.ss-head-title{font-size:23px;font-weight:900}.ss-groups{display:grid;grid-template-columns:1fr 1fr 1.55fr;gap:10px}.ss-group{border-radius:12px;padding:8px;border:1px solid}.ss-group.orange{border-color:#e96f00}.ss-group.green{border-color:#2f9f24}.ss-group.blue{border-color:#178fd6}.ss-group-title{font-size:18px;font-weight:900;padding:1px 4px 8px}.ss-group.orange .ss-group-title{color:#ff8a18}.ss-group.green .ss-group-title{color:#65d43b}.ss-group.blue .ss-group-title{color:#32a4ff}.ss-grid{display:grid;gap:7px}.ss-grid.two{grid-template-columns:repeat(2,minmax(0,1fr))}.ss-grid.three{grid-template-columns:repeat(3,minmax(0,1fr))}.ss-tile{min-height:155px;border-radius:10px;border:1px solid;padding:10px 7px;display:grid;grid-template-rows:44px 36px auto auto;align-items:center;justify-items:center;text-align:center;background:rgba(0,0,0,.14)}.ss-tile.orange{border-color:#d86c0b}.ss-tile.green{border-color:#379e2f}.ss-tile.blue{border-color:#178fd6}.ss-tile-icon{width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:25px;background:rgba(255,255,255,.06)}.ss-tile-title{font-size:12px;line-height:1.05;font-weight:900;display:flex;flex-direction:column;align-items:center;justify-content:center;white-space:nowrap}.ss-tile-value{font-size:26px;font-weight:900;line-height:1;margin-top:4px;white-space:nowrap}.ss-tile.orange .ss-tile-value{color:#ff8a18}.ss-tile.green .ss-tile-value{color:#61d63c}.ss-tile.blue .ss-tile-value{color:#32a4ff}.ss-tile-note{font-size:11px;color:#b8c1cc;margin-top:6px;line-height:1.15;max-width:150px}.ss-footer{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:9px;padding-top:8px;border-top:1px solid rgba(255,255,255,.08);font-size:11px;color:#aeb8c5}@media(max-width:760px){.ss-groups{grid-template-columns:1fr}.ss-grid.two,.ss-grid.three{grid-template-columns:1fr 1fr}.ss-group.blue .ss-grid.three{grid-template-columns:1fr}}@media(max-width:480px){.ss-grid.two,.ss-grid.three{grid-template-columns:1fr}}
</style>
<div class="solix-settings"><div class="ss-head"><div class="ss-head-icon">⚙️</div><div class="ss-head-title">EINSTELLUNGEN UND GRENZWERTE</div></div><div class="ss-groups"><div class="ss-group orange"><div class="ss-group-title">⚡ LEISTUNG</div><div class="ss-grid two">${powerTiles}</div></div><div class="ss-group green"><div class="ss-group-title">🔋 AKKU</div><div class="ss-grid two">${batteryTiles}</div></div><div class="ss-group blue"><div class="ss-group-title">🌐 NETZ</div><div class="ss-grid three">${gridTiles}</div></div></div><div class="ss-footer"><span>Site-ID: ${this.escapeHtml(site?.siteId||'–')}</span><span>Keine Schreibzugriffe aktiv</span></div></div>`;
    }

    buildDashboardWidgetHtml(site) {
        const live = this.buildSiteWidgetHtml(site);
        const settings = this.buildSettingsWidgetHtml(site);
        const strip = html => html.replace(/<style>[\s\S]*?<\/style>/, '');
        const liveStyle = (live.match(/<style>[\s\S]*?<\/style>/) || [''])[0];
        const settingsStyle = (settings.match(/<style>[\s\S]*?<\/style>/) || [''])[0];
        return `${liveStyle}${settingsStyle}<style>.solix-dashboard{display:grid;gap:10px}</style><div class="solix-dashboard">${strip(live)}${strip(settings)}</div>`;
    }

    buildGen4InfoWidgetHtml(site) {
        const settings = site?.settings || {};
        const fields = Array.isArray(settings.gen4Fields) ? settings.gen4Fields : [];
        const power = site?.power || {};
        const battery = site?.battery || {};
        const devices = site?.devices || {};
        const bank = devices?.solarbank || {};
        const meter = devices?.smartmeter || {};

        const formatPower = value =>
            Number.isFinite(Number(value)) ? `${Math.round(Number(value))} W` : '–';

        const formatPercent = value =>
            Number.isFinite(Number(value)) ? `${Math.round(Number(value))} %` : '–';

        const modeLabels = {
            0: 'Unbekannt / Standard',
            1: 'Manuell',
            2: 'Zeitplan',
            3: 'Eigenverbrauch',
            4: 'Backup',
            5: 'Tarif',
            6: 'Smart Meter',
            7: 'Smart Meter / Automatik'
        };

        const modeRaw = settings.operatingMode;
        const modeLabel =
            modeRaw === null || modeRaw === undefined || modeRaw === ''
                ? '–'
                : (modeLabels[Number(modeRaw)] || `Modus ${modeRaw}`);

        const item = (label, value, note = '') => `
<div class="sg5-item">
    <div class="sg5-label">${this.escapeHtml(label)}</div>
    <div class="sg5-value">${this.escapeHtml(String(value))}</div>
    ${note ? `<div class="sg5-note">${this.escapeHtml(note)}</div>` : ''}
</div>`;

        const outputItems = [
            item('Ausgangsleistung App', formatPower(settings.appOutputPower), 'max_load'),
            item('Aktuelle Ausgangsleistung', formatPower(settings.currentOutputPower), 'ac_output_power'),
            item('Zeitplan-Maximum', formatPower(settings.scheduleMaxLoad), 'schedule.max_load'),
            item('Hauslast-Zielwert', formatPower(settings.homeLoadPreset), 'home_load_preset')
        ].join('');

        const batteryItems = [
            item('Akkustand', formatPercent(battery.soc)),
            item('Obere Ladegrenze', formatPercent(settings.chargeUpperLimit)),
            item('Untere Entladegrenze', formatPercent(settings.dischargeLowerLimit)),
            item('Backup-Reserve', formatPercent(settings.backupReserve),
                settings.backupReserveEnabled === true ? 'aktiv' :
                settings.backupReserveEnabled === false ? 'inaktiv' : '')
        ].join('');

        const systemItems = [
            item('Betriebsmodus', modeLabel, `usage_mode=${modeRaw ?? '–'}`),
            item('Solarbank', bank?.online === true ? 'Online' : 'Offline', bank?.firmware || '–'),
            item('Smart Meter', meter?.online === true ? 'Online' : 'Offline', meter?.firmware || '–'),
            item('Gen4-Rohfelder', fields.length, 'vollständig als JSON verfügbar')
        ].join('');

        return `
<style>
.solix-gen4-compact{
    font-family:Arial,sans-serif;
    color:#fff;
    background:linear-gradient(145deg,#07111d,#0e1b29);
    padding:18px;
    border-radius:16px;
    border:1px solid rgba(255,255,255,.08);
    box-sizing:border-box
}
.solix-gen4-compact *{box-sizing:border-box}
.sg5-head{display:flex;justify-content:space-between;gap:14px;align-items:flex-start;margin-bottom:14px}
.sg5-title{font-size:28px;font-weight:900}
.sg5-subtitle{font-size:14px;color:#aeb8c5;margin-top:4px}
.sg5-badge{font-size:13px;color:#52d273;border:1px solid #1a8e43;padding:7px 10px;border-radius:9px}
.sg5-groups{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.sg5-group{border:1px solid rgba(255,255,255,.09);border-radius:12px;padding:12px;background:rgba(255,255,255,.03)}
.sg5-group-title{font-size:18px;font-weight:900;margin-bottom:9px}
.sg5-group.power .sg5-group-title{color:#ff9b37}
.sg5-group.battery .sg5-group-title{color:#65d43b}
.sg5-group.system .sg5-group-title{color:#56a8ff}
.sg5-items{display:grid;gap:8px}
.sg5-item{padding:10px;border-radius:9px;background:rgba(0,0,0,.16);border:1px solid rgba(255,255,255,.06)}
.sg5-label{font-size:13px;color:#aeb8c5}
.sg5-value{font-size:22px;font-weight:900;margin-top:4px;overflow-wrap:anywhere}
.sg5-note{font-size:11px;color:#7f8b98;margin-top:4px;font-family:monospace}
.sg5-footer{margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,.08);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;color:#aeb8c5}
@media(max-width:900px){.sg5-groups{grid-template-columns:1fr}}
</style>
<div class="solix-gen4-compact">
    <div class="sg5-head">
        <div>
            <div class="sg5-title">Gen4 Systeminformationen · ${this.escapeHtml(site?.siteName || '')}</div>
            <div class="sg5-subtitle">${this.escapeHtml(site?.siteId || '-')}</div>
        </div>
        <div class="sg5-badge">${fields.length} API-Felder erkannt</div>
    </div>

    <div class="sg5-groups">
        <section class="sg5-group power">
            <div class="sg5-group-title">⚡ Leistung</div>
            <div class="sg5-items">${outputItems}</div>
        </section>

        <section class="sg5-group battery">
            <div class="sg5-group-title">🔋 Akku</div>
            <div class="sg5-items">${batteryItems}</div>
        </section>

        <section class="sg5-group system">
            <div class="sg5-group-title">⚙️ System</div>
            <div class="sg5-items">${systemItems}</div>
        </section>
    </div>

    <div class="sg5-footer">
        <span>Rohdaten: settings.gen4FieldsJson</span>
        <span>Zeitplan: settings.scheduleJson</span>
        <span>Feature-Schalter: settings.featureSwitchJson</span>
    </div>
</div>`;
    }

    async ensureSiteObjects(site) {
        const key = this.siteKey(site);
        const root = `sites.${key}`;

        await this.extendObjectAsync('sites', {
            type: 'channel',
            common: { name: 'Anker Sites' },
            native: {}
        });
        await this.extendObjectAsync(root, {
            type: 'channel',
            common: { name: site.siteName || key },
            native: {}
        });

        const definitions = {
            [`${root}.info.id`]: ['Site-ID', 'string', 'text', ''],
            [`${root}.info.name`]: ['Site-Name', 'string', 'text', ''],
            [`${root}.info.primary`]: ['Haupt-Site', 'boolean', 'indicator', ''],
            [`${root}.info.deviceCount`]: ['Anzahl Geräte', 'number', 'value', ''],
            [`${root}.info.mqttConnected`]: ['MQTT verbunden', 'boolean', 'indicator.connected', ''],
            [`${root}.info.mqttUsed`]: ['MQTT-Werte verwendet', 'boolean', 'indicator', ''],
            [`${root}.info.onlineDeviceCount`]: ['Geräte online', 'number', 'value', ''],
            [`${root}.info.offlineDeviceCount`]: ['Geräte offline', 'number', 'value', ''],
            [`${root}.info.knownDeviceCount`]: ['Bekannte Geräte', 'number', 'value', ''],
            [`${root}.info.unknownDeviceCount`]: ['Unbekannte Geräte', 'number', 'value', ''],
            [`${root}.info.deviceTypesJson`]: ['Gerätetypen JSON', 'string', 'json', ''],
            [`${root}.devices.inventoryHtml`]: ['Geräteübersicht HTML', 'string', 'html', ''],
            [`${root}.diagnosis.overallStatus`]: ['Gesamtstatus Diagnose', 'string', 'text', ''],
            [`${root}.diagnosis.severity`]: ['Diagnose Schweregrad', 'string', 'text', ''],
            [`${root}.diagnosis.mqtt`]: ['Diagnose MQTT', 'string', 'text', ''],
            [`${root}.diagnosis.solarbank`]: ['Diagnose Solarbank', 'string', 'text', ''],
            [`${root}.diagnosis.smartMeter`]: ['Diagnose Smart Meter', 'string', 'text', ''],
            [`${root}.diagnosis.warningCount`]: ['Anzahl Diagnosewarnungen', 'number', 'value', ''],
            [`${root}.diagnosis.warningsJson`]: ['Diagnosewarnungen JSON', 'string', 'json', ''],
            [`${root}.diagnosis.recommendation`]: ['Diagnoseempfehlung', 'string', 'text', ''],
            [`${root}.diagnosis.updatedAt`]: ['Diagnose aktualisiert', 'string', 'date', ''],
            [`${root}.diagnosis.text`]: ['Site-Diagnose', 'string', 'text', ''],
            [`${root}.diagnosis.html`]: ['Site-Diagnose HTML', 'string', 'html', ''],
            [`${root}.widget.html`]: ['Anlagen-Widget HTML', 'string', 'html', ''],
            [`${root}.settingsWidget.html`]: ['Einstellungs-Widget HTML', 'string', 'html', ''],
            [`${root}.dashboard.html`]: ['SOLIX Dashboard HTML', 'string', 'html', ''],
            [`${root}.settings.appOutputPower`]: ['Ausgangsleistung App', 'number', 'value.power', 'W'],
            [`${root}.settings.appOutputPowerSource`]: ['Quelle Ausgangsleistung App', 'string', 'text', ''],
            [`${root}.settings.powerCandidatesJson`]: ['Leistungswerte Diagnose JSON', 'string', 'json', ''],
            [`${root}.settings.outputPowerSetpoint`]: ['Ausgangsleistung Sollwert intern', 'number', 'value.power', 'W'],
            [`${root}.settings.systemOutputPowerSetpoint`]: ['System-Ausgangsleistung Sollwert', 'number', 'value.power', 'W'],
            [`${root}.settings.presetSystemOutputPower`]: ['Voreingestellte System-Ausgangsleistung', 'number', 'value.power', 'W'],
            [`${root}.settings.homeLoadPreset`]: ['Hauslast-Vorgabe', 'number', 'value.power', 'W'],
            [`${root}.settings.chargeUpperLimit`]: ['Obere Ladegrenze', 'number', 'value.battery', '%'],
            [`${root}.settings.dischargeLowerLimit`]: ['Untere Entladegrenze', 'number', 'value.battery', '%'],
            [`${root}.settings.acInputLimit`]: ['AC-Eingangsgrenze', 'number', 'value.power', 'W'],
            [`${root}.settings.outputCutoff`]: ['Ausgabe-Abschaltgrenze', 'number', 'value', '%'],
            [`${root}.settings.inputCutoff`]: ['Eingabe-Abschaltgrenze', 'number', 'value', '%'],
            [`${root}.settings.activeChargeSoc`]: ['Aktiver Lade-SOC', 'number', 'value.battery', '%'],
            [`${root}.settings.customRateChargeEnabled`]: ['Individuelles Laden aktiviert', 'boolean', 'indicator', ''],
            [`${root}.settings.gridExportDisabled`]: ['Netzeinspeisung deaktiviert', 'boolean', 'indicator', ''],
            [`${root}.settings.priorityDischargeEnabled`]: ['Priorisierte Entladung aktiviert', 'boolean', 'indicator', ''],
            [`${root}.settings.gridChargingActive`]: ['Netzladen aktiv', 'boolean', 'indicator', ''],
            [`${root}.settings.operatingMode`]: ['Betriebsmodus', 'string', 'text', ''],
            [`${root}.settings.currentOutputPower`]: ['Aktuelle Ausgangsleistung', 'number', 'value.power', 'W'],
            [`${root}.settings.backupReserve`]: ['Backup-Reserve', 'number', 'value', '%'],
            [`${root}.settings.backupReserveEnabled`]: ['Backup-Reserve aktiv', 'boolean', 'indicator', ''],
            [`${root}.settings.rawMaxLoad`]: ['Rohwert max_load', 'number', 'value.power', 'W'],
            [`${root}.settings.scheduleMaxLoad`]: ['Zeitplan max_load', 'number', 'value.power', 'W'],
            [`${root}.settings.scheduleJson`]: ['Zeitplan Rohdaten JSON', 'string', 'json', ''],
            [`${root}.settings.featureSwitchJson`]: ['Feature-Schalter JSON', 'string', 'json', ''],
            [`${root}.settings.gen4FieldsJson`]: ['Gen4 Felder JSON', 'string', 'json', ''],
            [`${root}.settings.gen4FieldCount`]: ['Gefundene Gen4 Felder', 'number', 'value', ''],
            [`${root}.settings.gen4InfoHtml`]: ['Gen4 Informations-Widget', 'string', 'html', ''],
            [`${root}.control.enabled`]: ['Experimentelle Schreibzugriffe freigeben', 'boolean', 'switch.enable', '', { write: true }],
            [`${root}.control.maxOutputPower`]: ['Maximale Ausgangsleistung setzen (experimentell)', 'number', 'level', 'W', { write: true, min: 0, max: 2500, step: 10 }],
            [`${root}.control.actualMaxOutputPower`]: ['Aktuelle maximale Ausgangsleistung', 'number', 'value.power', 'W'],
            [`${root}.control.pending`]: ['Schreibbefehl läuft', 'boolean', 'indicator.working', ''],
            [`${root}.control.verified`]: ['Schreibbefehl bestätigt', 'boolean', 'indicator', ''],
            [`${root}.control.lastCommand`]: ['Letzter Schreibbefehl', 'string', 'text', ''],
            [`${root}.control.lastResult`]: ['Letztes Schreibergebnis', 'string', 'json', ''],
            [`${root}.control.lastError`]: ['Letzter Schreibfehler', 'string', 'text', ''],
            [`${root}.control.lastChanged`]: ['Letzte Änderung', 'string', 'date', ''],
            [`${root}.control.experimental`]: ['Schreibsteuerung experimentell', 'boolean', 'indicator', ''],
            [`${root}.devices.solarbank.serial`]: ['Solarbank Seriennummer', 'string', 'text', ''],
            [`${root}.devices.solarbank.name`]: ['Solarbank Name', 'string', 'text', ''],
            [`${root}.devices.solarbank.model`]: ['Solarbank Modell', 'string', 'text', ''],
            [`${root}.devices.solarbank.generation`]: ['Solarbank Generation', 'number', 'value', ''],
            [`${root}.devices.solarbank.online`]: ['Solarbank online', 'boolean', 'indicator.reachable', ''],
            [`${root}.devices.solarbank.firmware`]: ['Solarbank Firmware', 'string', 'text', ''],
            [`${root}.devices.smartmeter.name`]: ['Smart Meter Name', 'string', 'text', ''],
            [`${root}.devices.smartmeter.model`]: ['Smart Meter Modell', 'string', 'text', ''],
            [`${root}.devices.smartmeter.online`]: ['Smart Meter online', 'boolean', 'indicator.reachable', ''],
            [`${root}.devices.smartmeter.firmware`]: ['Smart Meter Firmware', 'string', 'text', ''],
            [`${root}.power.solar`]: ['Solarleistung', 'number', 'value.power', 'W'],
            [`${root}.power.home`]: ['Hausverbrauch', 'number', 'value.power', 'W'],
            [`${root}.power.gridImport`]: ['Netzbezug', 'number', 'value.power', 'W'],
            [`${root}.power.gridExport`]: ['Einspeisung', 'number', 'value.power', 'W'],
            [`${root}.power.batteryCharge`]: ['Batterieladung', 'number', 'value.power', 'W'],
            [`${root}.power.batteryDischarge`]: ['Batterieentladung', 'number', 'value.power', 'W'],
            [`${root}.power.pv1`]: ['PV1 Leistung', 'number', 'value.power', 'W'],
            [`${root}.power.pv2`]: ['PV2 Leistung', 'number', 'value.power', 'W'],
            [`${root}.power.pv3`]: ['PV3 Leistung', 'number', 'value.power', 'W'],
            [`${root}.power.pv4`]: ['PV4 Leistung', 'number', 'value.power', 'W'],
            [`${root}.battery.soc`]: ['Ladezustand', 'number', 'value.battery', '%'],
            [`${root}.battery.temperature`]: ['Batterietemperatur', 'number', 'value.temperature', '°C'],
            [`${root}.battery.moduleCount`]: ['Speichermodule', 'number', 'value', ''],
            [`${root}.battery.expansionCount`]: ['Erweiterungsmodule', 'number', 'value', ''],
            [`${root}.temperature.device`]: ['Gerätetemperatur', 'number', 'value.temperature', '°C'],
            [`${root}.temperature.inverter`]: ['Wechselrichtertemperatur', 'number', 'value.temperature', '°C'],
            [`${root}.temperature.ambient`]: ['Umgebungstemperatur', 'number', 'value.temperature', '°C'],
            [`${root}.energy.source`]: ['Quelle Tagesenergie', 'string', 'text', ''],
            [`${root}.energy.today.solar`]: ['Solarproduktion heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.gridImport`]: ['Netzbezug heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.gridExport`]: ['Einspeisung heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.home`]: ['Hausverbrauch heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.batteryCharge`]: ['Batterieladung heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.batteryDischarge`]: ['Batterieentladung heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.pv1`]: ['PV1 Produktion heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.pv2`]: ['PV2 Produktion heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.pv3`]: ['PV3 Produktion heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.pv4`]: ['PV4 Produktion heute', 'number', 'value.energy', 'kWh'],
            [`${root}.energy.today.autarky`]: ['Autarkie heute', 'number', 'value', '%'],
            [`${root}.energy.today.selfConsumption`]: ['Eigenverbrauch heute', 'number', 'value', '%'],
            [`${root}.energy.availableCount`]: ['Verfügbare Tagesenergiewerte', 'number', 'value', ''],
            [`${root}.energy.widgetHtml`]: ['Energie-Widget HTML', 'string', 'html', '']
        };

        for (const [id, definition] of Object.entries(definitions)) {
            const [name, type, role, unit, options = {}] = definition;
            await this.ensureDynamicState(id, name, type, role, unit, options);
        }

        const enabledState = await this.getStateAsync(`${root}.control.enabled`);
        if (!enabledState || enabledState.val === null || enabledState.val === undefined) {
            await this.setStateAsync(`${root}.control.enabled`, false, true);
        }
        const controlDefaults = {
            [`${root}.control.pending`]: false,
            [`${root}.control.verified`]: false,
            [`${root}.control.lastCommand`]: '',
            [`${root}.control.lastResult`]: '',
            [`${root}.control.lastError`]: '',
            [`${root}.control.lastChanged`]: ''
        };

        for (const [id, defaultValue] of Object.entries(controlDefaults)) {
            const state = await this.getStateAsync(id);
            if (!state || state.val === null || state.val === undefined) {
                await this.setStateAsync(id, defaultValue, true);
            }
        }
        return root;
    }

    async loadSiteIntegrationState() {
        if (this.siteIntegrationLoaded) return;
        this.siteIntegrationLoaded = true;
        try {
            const stored = JSON.parse(await fsp.readFile(this.siteIntegrationFile, 'utf8'));
            if (stored && typeof stored.sites === 'object') this.siteIntegrations = stored.sites;
        } catch {
            this.siteIntegrations = {};
        }
    }

    async persistSiteIntegrationState() {
        try {
            await fsp.mkdir(this.dataDir, { recursive: true });
            const temp = `${this.siteIntegrationFile}.tmp`;
            await fsp.writeFile(temp, JSON.stringify({
                version: 1,
                sites: this.siteIntegrations,
                updatedAt: new Date().toISOString()
            }, null, 2), 'utf8');
            await fsp.rename(temp, this.siteIntegrationFile);
        } catch (error) {
            this.log.warn(`Site-Tagesintegration konnte nicht gespeichert werden: ${safeErrorMessage(error)}`);
        }
    }

    async integrateSiteEnergy(sites, now) {
        if (!Array.isArray(sites)) return;
        if (!this.siteIntegrationLoaded) await this.loadSiteIntegrationState();

        const date = this.localDateKey(now);
        const maxElapsedMs = Math.max(60, Number(this.config.pollInterval) || DEFAULT_POLL_SECONDS) * 2000;
        const keys = ['solar', 'gridImport', 'gridExport', 'home', 'batteryCharge', 'batteryDischarge', 'pv1', 'pv2', 'pv3', 'pv4'];

        for (const site of sites) {
            const siteId = String(site?.siteId || '');
            if (!siteId) continue;

            let entry = this.siteIntegrations[siteId];
            if (!entry || entry.date !== date) {
                entry = {
                    date,
                    totals: Object.fromEntries(keys.map(key => [key, 0])),
                    lastSampleTs: now
                };
                this.siteIntegrations[siteId] = entry;
                continue;
            }

            if (!entry.lastSampleTs) {
                entry.lastSampleTs = now;
                continue;
            }

            const elapsedMs = Math.min(Math.max(0, now - Number(entry.lastSampleTs)), maxElapsedMs);
            entry.lastSampleTs = now;
            const hours = elapsedMs / 3600000;
            const power = {
                solar: site.power?.solar,
                gridImport: site.power?.gridImport,
                gridExport: site.power?.gridExport,
                home: site.power?.home,
                batteryCharge: site.power?.batteryCharge,
                batteryDischarge: site.power?.batteryDischarge,
                pv1: site.pv?.pv1?.power,
                pv2: site.pv?.pv2?.power,
                pv3: site.pv?.pv3?.power,
                pv4: site.pv?.pv4?.power
            };

            for (const [key, value] of Object.entries(power)) {
                const watts = Number(value);
                if (Number.isFinite(watts) && watts >= 0) {
                    entry.totals[key] = Math.max(0, Number(entry.totals[key] || 0) + watts * hours / 1000);
                }
            }
        }

        await this.persistSiteIntegrationState();
    }

    siteEnergy(site, key) {
        const rawValue = key.startsWith('pv')
            ? site?.pv?.[key]?.today
            : site?.energy?.today?.[key];

        if (rawValue === null || rawValue === undefined || rawValue === '') {
            return { value: null, available: false, source: 'nicht verfügbar' };
        }

        const value = Number(rawValue);
        if (!Number.isFinite(value) || value < 0) {
            return { value: null, available: false, source: 'nicht verfügbar' };
        }

        return {
            value: Math.round(value * 1000) / 1000,
            available: true,
            source: 'Anker'
        };
    }

    calculateEnergyMetrics(energy) {
        const clamp = value => Math.max(0, Math.min(100, value));
        const home = energy?.home?.value;
        const gridImport = energy?.gridImport?.value;
        const solar = energy?.solar?.value;
        const gridExport = energy?.gridExport?.value;

        const autarky =
            energy?.home?.available &&
            energy?.gridImport?.available &&
            Number(home) > 0
                ? Math.round(clamp((Number(home) - Number(gridImport)) / Number(home) * 100) * 10) / 10
                : null;

        const selfConsumption =
            energy?.solar?.available &&
            energy?.gridExport?.available &&
            Number(solar) > 0
                ? Math.round(clamp((Number(solar) - Number(gridExport)) / Number(solar) * 100) * 10) / 10
                : null;

        return { autarky, selfConsumption };
    }

    buildEnergyWidgetHtml(site, energy, metrics, source) {
        const formatEnergy = item =>
            item?.available && Number.isFinite(Number(item.value))
                ? `${Number(item.value).toFixed(2)} kWh`
                : '–';

        const formatPercent = value => {
            if (value === null || value === undefined || value === '') {
                return '–';
            }

            const parsed = Number(value);
            return Number.isFinite(parsed) ? `${parsed.toFixed(1)} %` : '–';
        };

        const availableCount = Object.values(energy || {})
            .filter(item => item?.available === true).length;

        const tile = (icon, label, value, cssClass) => `
<div class="se-tile ${cssClass}">
    <div class="se-icon">${icon}</div>
    <div class="se-label">${this.escapeHtml(label)}</div>
    <div class="se-value">${this.escapeHtml(value)}</div>
</div>`;

        const tiles = [
            tile('☀️', 'Solarproduktion', formatEnergy(energy.solar), 'solar'),
            tile('🏠', 'Hausverbrauch', formatEnergy(energy.home), 'home'),
            tile('⚡', 'Netzbezug', formatEnergy(energy.gridImport), 'grid'),
            tile('↗', 'Einspeisung', formatEnergy(energy.gridExport), 'export'),
            tile('🔋', 'Akku geladen', formatEnergy(energy.batteryCharge), 'battery'),
            tile('🔋', 'Akku entladen', formatEnergy(energy.batteryDischarge), 'battery'),
            tile('🛡️', 'Autarkie', formatPercent(metrics.autarky), 'metric'),
            tile('♻️', 'Eigenverbrauch', formatPercent(metrics.selfConsumption), 'metric')
        ].join('');

        return `
<style>
.solix-energy{
    font-family:Arial,sans-serif;
    color:#fff;
    background:linear-gradient(145deg,#07111d,#0e1b29);
    padding:18px;
    border-radius:16px;
    border:1px solid rgba(255,255,255,.08);
    box-sizing:border-box
}
.solix-energy *{box-sizing:border-box}
.se-head{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;margin-bottom:14px}
.se-title{font-size:28px;font-weight:900}
.se-subtitle{font-size:14px;color:#aeb8c5;margin-top:4px}
.se-source{font-size:14px;color:#aeb8c5;text-align:right}
.se-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.se-tile{
    min-height:132px;
    padding:14px;
    border-radius:12px;
    background:rgba(255,255,255,.04);
    border:1px solid rgba(255,255,255,.1);
    display:flex;
    flex-direction:column;
    align-items:center;
    justify-content:center;
    text-align:center
}
.se-tile.solar{border-color:#d9b400}
.se-tile.home{border-color:#178fd6}
.se-tile.grid{border-color:#e96f00}
.se-tile.export{border-color:#1eaa55}
.se-tile.battery{border-color:#379e2f}
.se-tile.metric{border-color:#8d63d8}
.se-icon{font-size:30px;margin-bottom:7px}
.se-label{font-size:15px;font-weight:800;color:#c4ccd5}
.se-value{font-size:26px;font-weight:900;margin-top:7px}
.se-tile.solar .se-value{color:#ffd45c}
.se-tile.home .se-value{color:#56a8ff}
.se-tile.grid .se-value{color:#ff8a18}
.se-tile.export .se-value{color:#52d273}
.se-tile.battery .se-value{color:#66d646}
.se-tile.metric .se-value{color:#b695ff}
.se-note{
    margin-top:13px;
    padding-top:11px;
    border-top:1px solid rgba(255,255,255,.08);
    color:#aeb8c5;
    font-size:13px;
    display:flex;
    justify-content:space-between;
    gap:10px;
    flex-wrap:wrap
}
@media(max-width:950px){.se-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:560px){.se-grid{grid-template-columns:1fr}.se-head{flex-direction:column}.se-source{text-align:left}}
</style>
<div class="solix-energy">
    <div class="se-head">
        <div>
            <div class="se-title">Energie heute · ${this.escapeHtml(site?.siteName || '')}</div>
            <div class="se-subtitle">${this.escapeHtml(site?.siteId || '-')}</div>
        </div>
        <div class="se-source">${this.escapeHtml(source)}</div>
    </div>

    <div class="se-grid">${tiles}</div>

    <div class="se-note">
        <span>${availableCount} von ${Object.keys(energy).length} Anker-Tageswerten verfügbar</span>
        <span>Fehlende Werte werden nicht hochgerechnet.</span>
    </div>
</div>`;
    }

    buildOverviewHtml(sites, totals) {
        const rows = sites.map(site => {
            const devices = Array.isArray(site?.devices?.all) ? site.devices.all : [];
            const online = devices.filter(device => device?.online === true).length;
            const offline = devices.filter(device => device?.online === false).length;
            const soc = Number(site?.battery?.soc);

            return `
<tr>
<td>${this.escapeHtml(site?.siteName || site?.siteId || '-')}</td>
<td>${Number(site?.power?.solar || 0).toFixed(0)} W</td>
<td>${Number(site?.power?.home || 0).toFixed(0)} W</td>
<td>${Number(site?.power?.gridImport || 0).toFixed(0)} W</td>
<td>${Number(site?.power?.gridExport || 0).toFixed(0)} W</td>
<td>${Number.isFinite(soc) ? soc.toFixed(0) + ' %' : '-'}</td>
<td>${site?.mqtt?.connected ? '<span class="ok">verbunden</span>' : '<span class="bad">getrennt</span>'}</td>
<td><span class="ok">${online}</span> / <span class="${offline > 0 ? 'bad' : 'muted'}">${offline}</span></td>
</tr>`;
        }).join('');

        return `
<style>
.solix-overview{font-family:Arial,sans-serif;background:#1f232b;color:#fff;padding:14px;border-radius:10px}
.solix-overview h3{margin:0 0 12px;font-size:19px}
.solix-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:14px}
.solix-card{background:rgba(255,255,255,.06);padding:10px;border-radius:8px}
.solix-label{display:block;color:#9ea7b3;font-size:12px;margin-bottom:3px}
.solix-value{font-size:18px;font-weight:bold}
.solix-overview table{width:100%;border-collapse:collapse;font-size:13px}
.solix-overview th,.solix-overview td{padding:7px;border-bottom:1px solid rgba(255,255,255,.08);text-align:left}
.solix-overview th{color:#b9c2cf}
.solix-overview .ok{color:#52d273;font-weight:bold}
.solix-overview .bad{color:#ff6b6b;font-weight:bold}
.solix-overview .muted{color:#9ea7b3}
</style>
<div class="solix-overview">
<h3>Anker SOLIX Kontoübersicht</h3>
<div class="solix-summary">
<div class="solix-card"><span class="solix-label">Sites</span><span class="solix-value">${totals.siteCount}</span></div>
<div class="solix-card"><span class="solix-label">Geräte</span><span class="solix-value">${totals.deviceCount}</span></div>
<div class="solix-card"><span class="solix-label">Online</span><span class="solix-value">${totals.onlineDeviceCount}</span></div>
<div class="solix-card"><span class="solix-label">Offline</span><span class="solix-value">${totals.offlineDeviceCount}</span></div>
</div>
<table>
<thead><tr><th>Site</th><th>Solar</th><th>Haus</th><th>Netzbezug</th><th>Einspeisung</th><th>Akku</th><th>MQTT</th><th>Online / Offline</th></tr></thead>
<tbody>${rows}</tbody>
</table>
</div>`;
    }

    async ensureOverviewObjects() {
        await this.extendObjectAsync('overview', {
            type: 'channel',
            common: { name: 'Gesamtübersicht' },
            native: {}
        });

        const defs = {
            'overview.siteCount': ['Sites', 'number', 'value', ''],
            'overview.deviceCount': ['Geräte gesamt', 'number', 'value', ''],
            'overview.onlineDeviceCount': ['Geräte online', 'number', 'value', ''],
            'overview.offlineDeviceCount': ['Geräte offline', 'number', 'value', ''],
            'overview.html': ['Kontoübersicht HTML', 'string', 'html', '']
        };

        for (const [id, [name, type, role, unit]] of Object.entries(defs)) {
            await this.ensureDynamicState(id, name, type, role, unit);
        }
    }

    async applyOverview(sites) {
        const safeSites = Array.isArray(sites) ? sites : [];
        const allDevices = safeSites.flatMap(site =>
            Array.isArray(site?.devices?.all) ? site.devices.all : []
        );

        const totals = {
            siteCount: safeSites.length,
            deviceCount: allDevices.length,
            onlineDeviceCount: allDevices.filter(device => device?.online === true).length,
            offlineDeviceCount: allDevices.filter(device => device?.online === false).length
        };

        await this.ensureOverviewObjects();

        const values = {
            'overview.siteCount': totals.siteCount,
            'overview.deviceCount': totals.deviceCount,
            'overview.onlineDeviceCount': totals.onlineDeviceCount,
            'overview.offlineDeviceCount': totals.offlineDeviceCount,
            'overview.html': this.buildOverviewHtml(safeSites, totals)
        };

        for (const [id, value] of Object.entries(values)) {
            await this.setStateAsync(id, value, true);
        }

        const obsolete = [
            'overview.totalSolarPower',
            'overview.totalHomePower',
            'overview.totalGridImport',
            'overview.totalGridExport',
            'overview.totalBatteryCharge',
            'overview.totalBatteryDischarge',
            'overview.averageSoc'
        ];

        for (const id of obsolete) {
            try {
                if (await this.getObjectAsync(id)) {
                    await this.delObjectAsync(id);
                    this.log.info(`Veralteter Overview-Datenpunkt entfernt: ${id}`);
                }
            } catch (error) {
                this.log.warn(`Overview-Datenpunkt konnte nicht entfernt werden (${id}): ${safeErrorMessage(error)}`);
            }
        }
    }

    async cleanupLegacySiteObjects(sites) {
        if (!Array.isArray(sites)) return;

        for (const site of sites) {
            const root = `sites.${this.siteKey(site)}`;
            const legacyAll = `${root}.devices.all`;

            try {
                const legacyObject = await this.getObjectAsync(legacyAll);
                if (legacyObject) {
                    await this.delObjectAsync(legacyAll, { recursive: true });
                    this.log.info(`Veraltete Geräte-Struktur entfernt: ${legacyAll}`);
                }
            } catch (error) {
                this.log.warn(
                    `Veraltete Geräte-Struktur konnte nicht entfernt werden (${legacyAll}): ${safeErrorMessage(error)}`
                );
            }
        }
    }

    async applySites(sites) {
        if (!Array.isArray(sites)) return;

        for (const site of sites) {
            const root = await this.ensureSiteObjects(site);
            const energy = {};
            for (const key of ['solar', 'gridImport', 'gridExport', 'home', 'batteryCharge', 'batteryDischarge', 'pv1', 'pv2', 'pv3', 'pv4']) {
                energy[key] = this.siteEnergy(site, key);
            }
            const availableEnergyCount = Object.values(energy)
                .filter(item => item.available === true).length;
            const source = availableEnergyCount > 0
                ? 'Anker-Tageswerte'
                : 'Keine Anker-Tageswerte verfügbar';
            const energyMetrics = this.calculateEnergyMetrics(energy);

            const bank = site.devices?.solarbank || {};
            const meter = site.devices?.smartmeter || {};
            this.siteControlTargets.set(root, {
                siteId: String(site.siteId || ''),
                siteName: String(site.siteName || root),
                deviceSn: String(bank.serial || ''),
                model: String(bank.model || ''),
                generation: Number(bank.generation) || 0
            });
            const allDevices = Array.isArray(site.devices?.all) ? site.devices.all : [];
            const onlineDeviceCount = allDevices.filter(device => device?.online === true).length;
            const offlineDeviceCount = allDevices.filter(device => device?.online === false).length;
            const deviceTypeSummary = this.summarizeDeviceTypes(allDevices);
            const diagnosis = this.evaluateSiteDiagnosis(site, source);
            const values = {
                [`${root}.info.id`]: site.siteId,
                [`${root}.info.name`]: site.siteName,
                [`${root}.info.primary`]: String(site.siteId) === String(this.config.siteId || ''),
                [`${root}.info.deviceCount`]: allDevices.length,
                [`${root}.info.mqttConnected`]: site.mqtt?.connected === true,
                [`${root}.info.mqttUsed`]: site.mqtt?.used === true,
                [`${root}.info.onlineDeviceCount`]: onlineDeviceCount,
                [`${root}.info.offlineDeviceCount`]: offlineDeviceCount,
                [`${root}.info.knownDeviceCount`]: deviceTypeSummary.known,
                [`${root}.info.unknownDeviceCount`]: deviceTypeSummary.unknown,
                [`${root}.info.deviceTypesJson`]: JSON.stringify(deviceTypeSummary.types),
                [`${root}.devices.inventoryHtml`]: this.buildDeviceInventoryHtml(site),
                [`${root}.diagnosis.overallStatus`]: diagnosis.overallStatus,
                [`${root}.diagnosis.severity`]: diagnosis.severity,
                [`${root}.diagnosis.mqtt`]: diagnosis.mqtt,
                [`${root}.diagnosis.solarbank`]: diagnosis.solarbank,
                [`${root}.diagnosis.smartMeter`]: diagnosis.smartMeter,
                [`${root}.diagnosis.warningCount`]: diagnosis.warningCount,
                [`${root}.diagnosis.warningsJson`]: JSON.stringify(diagnosis.warnings),
                [`${root}.diagnosis.recommendation`]: diagnosis.recommendation,
                [`${root}.diagnosis.updatedAt`]: diagnosis.updatedAt,
                [`${root}.diagnosis.text`]: this.buildSiteDiagnosis(site, source),
                [`${root}.diagnosis.html`]: this.buildSiteDiagnosisHtml(site, source),
                [`${root}.widget.html`]: this.buildSiteWidgetHtml(site),
                [`${root}.settingsWidget.html`]: this.buildSettingsWidgetHtml(site),
                [`${root}.dashboard.html`]: this.buildDashboardWidgetHtml(site),
                [`${root}.settings.appOutputPower`]: site.settings?.appOutputPower,
                [`${root}.settings.appOutputPowerSource`]: site.settings?.appOutputPowerSource,
                [`${root}.settings.powerCandidatesJson`]: JSON.stringify(site.settings?.powerCandidates || []),
                [`${root}.settings.outputPowerSetpoint`]: site.settings?.outputPowerSetpoint,
                [`${root}.settings.systemOutputPowerSetpoint`]: site.settings?.systemOutputPowerSetpoint,
                [`${root}.settings.presetSystemOutputPower`]: site.settings?.presetSystemOutputPower,
                [`${root}.settings.homeLoadPreset`]: site.settings?.homeLoadPreset,
                [`${root}.settings.chargeUpperLimit`]: site.settings?.chargeUpperLimit,
                [`${root}.settings.dischargeLowerLimit`]: site.settings?.dischargeLowerLimit,
                [`${root}.settings.acInputLimit`]: site.settings?.acInputLimit,
                [`${root}.settings.outputCutoff`]: site.settings?.outputCutoff,
                [`${root}.settings.inputCutoff`]: site.settings?.inputCutoff,
                [`${root}.settings.activeChargeSoc`]: site.settings?.activeChargeSoc,
                [`${root}.settings.customRateChargeEnabled`]: site.settings?.customRateChargeEnabled,
                [`${root}.settings.gridExportDisabled`]: site.settings?.gridExportDisabled,
                [`${root}.settings.priorityDischargeEnabled`]: site.settings?.priorityDischargeEnabled,
                [`${root}.settings.gridChargingActive`]: site.settings?.gridChargingActive,
                [`${root}.settings.operatingMode`]: site.settings?.operatingMode,
                [`${root}.settings.currentOutputPower`]: site.settings?.currentOutputPower,
                [`${root}.settings.backupReserve`]: site.settings?.backupReserve,
                [`${root}.settings.backupReserveEnabled`]: site.settings?.backupReserveEnabled,
                [`${root}.settings.rawMaxLoad`]: site.settings?.rawMaxLoad,
                [`${root}.settings.scheduleMaxLoad`]: site.settings?.scheduleMaxLoad,
                [`${root}.settings.scheduleJson`]: JSON.stringify(site.settings?.scheduleData ?? null),
                [`${root}.settings.featureSwitchJson`]: JSON.stringify(site.settings?.featureSwitchData ?? null),
                [`${root}.settings.gen4FieldsJson`]: JSON.stringify(site.settings?.gen4Fields || []),
                [`${root}.settings.gen4FieldCount`]: Array.isArray(site.settings?.gen4Fields)
                    ? site.settings.gen4Fields.length
                    : 0,
                [`${root}.settings.gen4InfoHtml`]: this.buildGen4InfoWidgetHtml(site),
                [`${root}.control.actualMaxOutputPower`]: site.settings?.appOutputPower,
                [`${root}.control.experimental`]: true,
                [`${root}.devices.solarbank.serial`]: bank.serial,
                [`${root}.devices.solarbank.name`]: bank.name,
                [`${root}.devices.solarbank.model`]: bank.model,
                [`${root}.devices.solarbank.generation`]: bank.generation,
                [`${root}.devices.solarbank.online`]: bank.online,
                [`${root}.devices.solarbank.firmware`]: bank.firmware,
                [`${root}.devices.smartmeter.name`]: meter.name,
                [`${root}.devices.smartmeter.model`]: meter.model,
                [`${root}.devices.smartmeter.online`]: meter.online,
                [`${root}.devices.smartmeter.firmware`]: meter.firmware,
                [`${root}.power.solar`]: site.power?.solar,
                [`${root}.power.home`]: site.power?.home,
                [`${root}.power.gridImport`]: site.power?.gridImport,
                [`${root}.power.gridExport`]: site.power?.gridExport,
                [`${root}.power.batteryCharge`]: site.power?.batteryCharge,
                [`${root}.power.batteryDischarge`]: site.power?.batteryDischarge,
                [`${root}.power.pv1`]: site.pv?.pv1?.power,
                [`${root}.power.pv2`]: site.pv?.pv2?.power,
                [`${root}.power.pv3`]: site.pv?.pv3?.power,
                [`${root}.power.pv4`]: site.pv?.pv4?.power,
                [`${root}.battery.soc`]: site.battery?.soc,
                [`${root}.battery.temperature`]: site.battery?.temperature,
                [`${root}.battery.moduleCount`]: site.battery?.moduleCount,
                [`${root}.battery.expansionCount`]: site.battery?.expansionCount,
                [`${root}.temperature.device`]: site.temperature?.device,
                [`${root}.temperature.inverter`]: site.temperature?.inverter,
                [`${root}.temperature.ambient`]: site.temperature?.ambient,
                [`${root}.energy.source`]: source,
                [`${root}.energy.today.solar`]: energy.solar.value,
                [`${root}.energy.today.gridImport`]: energy.gridImport.value,
                [`${root}.energy.today.gridExport`]: energy.gridExport.value,
                [`${root}.energy.today.home`]: energy.home.value,
                [`${root}.energy.today.batteryCharge`]: energy.batteryCharge.value,
                [`${root}.energy.today.batteryDischarge`]: energy.batteryDischarge.value,
                [`${root}.energy.today.pv1`]: energy.pv1.value,
                [`${root}.energy.today.pv2`]: energy.pv2.value,
                [`${root}.energy.today.pv3`]: energy.pv3.value,
                [`${root}.energy.today.pv4`]: energy.pv4.value,
                [`${root}.energy.today.autarky`]: energyMetrics.autarky,
                [`${root}.energy.today.selfConsumption`]: energyMetrics.selfConsumption,
                [`${root}.energy.availableCount`]: availableEnergyCount,
                [`${root}.energy.widgetHtml`]: this.buildEnergyWidgetHtml(
                    site,
                    energy,
                    energyMetrics,
                    source
                )
            };

            for (const [id, value] of Object.entries(values)) {
                if (value !== null && value !== undefined && value !== '') {
                    await this.setStateAsync(id, value, true);
                } else if (id.startsWith(`${root}.energy.today.`)) {
                    await this.setStateAsync(id, null, true);
                }
            }

            for (let index = 0; index < allDevices.length; index++) {
                await this.ensureDeviceObjects(root, allDevices[index], index);
            }
        }
    }


    async onStateChange(id, state) {
        if (!state || state.ack || !id.startsWith(`${this.namespace}.sites.`)) return;

        const relativeId = id.slice(this.namespace.length + 1);
        const match = relativeId.match(/^(sites\.[^.]+)\.control\.(enabled|maxOutputPower)$/);
        if (!match) return;

        const root = match[1];
        const control = match[2];

        if (control === 'enabled') {
            await this.setStateAsync(relativeId, Boolean(state.val), true);
            this.log.warn(
                `Experimentelle Schreibzugriffe für ${root} wurden ${state.val ? 'freigegeben' : 'gesperrt'}.`
            );
            return;
        }

        await this.handleOutputPowerWrite(root, state.val);
    }

    async handleOutputPowerWrite(root, rawValue) {
        const commandState = `${root}.control.maxOutputPower`;
        const enabled = await this.getStateAsync(`${root}.control.enabled`);
        const target = this.siteControlTargets.get(root);

        const fail = async (message, details = {}) => {
            const timestamp = new Date().toISOString();
            const result = {
                success: false,
                experimental: true,
                command: 'set_output_power',
                requested: Number.isFinite(Number(rawValue)) ? Math.round(Number(rawValue)) : rawValue,
                error: message,
                details,
                timestamp
            };

            await this.setStateAsync(`${root}.control.pending`, false, true);
            await this.setStateAsync(`${root}.control.verified`, false, true);
            await this.setStateAsync(`${root}.control.lastError`, message, true);
            await this.setStateAsync(`${root}.control.lastResult`, JSON.stringify(result), true);
            await this.setStateAsync(`${root}.control.lastChanged`, timestamp, true);
            await this.setStateAsync(`${root}.control.enabled`, false, true);
            this.log.error(`${root}: ${message}`);
            this.log.warn(`${root}: Experimentelle Schreibzugriffe wurden nach dem Fehler automatisch gesperrt.`);
        };

        if (enabled?.val !== true) {
            await fail('Schreibzugriff ist gesperrt. Zuerst control.enabled auf true setzen.');
            const actual = await this.getStateAsync(`${root}.control.actualMaxOutputPower`);
            if (actual && actual.val !== null && actual.val !== undefined) {
                await this.setStateAsync(commandState, actual.val, true);
            }
            return;
        }

        if (this.controlRunning) {
            await fail('Ein anderer Schreibbefehl läuft bereits.');
            return;
        }

        const requested = Math.round(Number(rawValue));
        if (!Number.isFinite(requested) || requested < 0 || requested > 2500) {
            await fail('Ungültige Ausgangsleistung. Erlaubt sind 0 bis 2500 W.');
            return;
        }

        if (!target?.siteId || !target?.deviceSn) {
            await fail('Site-ID oder Solarbank-Seriennummer fehlt. Adapter zunächst vollständig abfragen lassen.');
            return;
        }

        this.controlRunning = true;
        await this.setStateAsync(commandState, requested, true);
        await this.setStateAsync(`${root}.control.pending`, true, true);
        await this.setStateAsync(`${root}.control.verified`, false, true);
        await this.setStateAsync(`${root}.control.lastError`, '', true);
        await this.setStateAsync(
            `${root}.control.lastCommand`,
            JSON.stringify({
                command: 'set_output_power',
                requested,
                siteId: target.siteId,
                deviceSn: target.deviceSn,
                model: target.model,
                timestamp: new Date().toISOString()
            }),
            true
        );

        try {
            this.log.warn(
                `${target.siteName}: Setze maximale Ausgangsleistung auf ${requested} W ` +
                `(Gerät ${target.model || target.deviceSn}).`
            );
            const result = await this.runControlBridge(target, requested);
            const storedResult = {
                ...result,
                experimental: true
            };
            await this.setStateAsync(`${root}.control.lastResult`, JSON.stringify(storedResult), true);
            await this.setStateAsync(`${root}.control.verified`, result?.verified === true, true);
            await this.setStateAsync(`${root}.control.lastChanged`, new Date().toISOString(), true);

            if (result?.verified === true) {
                await this.setStateAsync(`${root}.control.actualMaxOutputPower`, requested, true);
                this.log.info(`${target.siteName}: Ausgangsleistung ${requested} W wurde bestätigt.`);
            } else {
                this.log.warn(
                    `${target.siteName}: Schreibbefehl wurde gesendet, Rücklesewert aber noch nicht bestätigt.`
                );
            }

            this.setTimeout(() => this.poll().catch(error => {
                this.log.warn(`Kontrollabfrage fehlgeschlagen: ${safeErrorMessage(error)}`);
            }), 2500);
        } catch (error) {
            await fail(safeErrorMessage(error), {
                name: error?.name || 'Error',
                stack: String(error?.stack || '').slice(0, 4000)
            });
        } finally {
            this.controlRunning = false;
            await this.setStateAsync(`${root}.control.pending`, false, true);
        }
    }

    runControlBridge(target, requested) {
        return new Promise((resolve, reject) => {
            const script = path.join(__dirname, 'python', 'bridge.py');
            const args = [
                script,
                '--country', String(this.config.country || 'DE').trim().toUpperCase(),
                '--site-id', target.siteId,
                '--device-sn', target.deviceSn,
                '--set-output-power', String(requested)
            ];
            const env = {
                ...process.env,
                HOME: this.authDir,
                ANKERUSER: String(this.config.username || '').trim(),
                ANKERPASSWORD: String(this.config.password || '')
            };
            const child = spawn(this.runtimePython, args, {
                cwd: this.cacheDir,
                env,
                stdio: ['ignore', 'pipe', 'pipe']
            });
            let stdout = '';
            let stderr = '';
            const timeoutMs = Math.max(60, Number(this.config.timeout) || 180) * 1000;
            const timeout = setTimeout(() => {
                child.kill('SIGKILL');
                reject(new Error(`Schreibbefehl nach ${timeoutMs / 1000}s abgebrochen`));
            }, timeoutMs);

            child.stdout.on('data', chunk => { stdout += chunk.toString(); });
            child.stderr.on('data', chunk => { stderr += chunk.toString(); });
            child.on('error', error => {
                clearTimeout(timeout);
                reject(new Error(`Python-Schreibbefehl konnte nicht gestartet werden: ${error.message}`));
            });
            child.on('close', code => {
                clearTimeout(timeout);
                if (code !== 0) {
                    reject(new Error((stderr || stdout || `Python Exit-Code ${code}`).trim().slice(-4000)));
                    return;
                }
                try {
                    const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
                    resolve(JSON.parse(lines[lines.length - 1] || '{}'));
                } catch {
                    reject(new Error(`Ungültige Python-Schreibantwort: ${stdout.slice(-2000)}`));
                }
            });
        });
    }


    async setError(message) {
        this.log.error(message);
        await this.setStateAsync('info.lastError', String(message).slice(-5000), true);
    }

    onUnload(callback) {
        if (this.timer) this.clearInterval(this.timer);
        Promise.all([
            this.persistIntegrationState().catch(() => undefined),
            this.persistSiteIntegrationState().catch(() => undefined)
        ]).finally(callback);
    }
}

if (require.main !== module) {
    module.exports = options => new Solix4(options);
} else {
    new Solix4();
}
