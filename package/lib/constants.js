'use strict';

module.exports = Object.freeze({
    ADAPTER_VERSION: '5.5.0',
    RUNTIME_SCHEMA: 'solix4-runtime-550-compact-gen4-widget',
    DEFAULT_POLL_SECONDS: 600,
    DEFAULT_DETAILS_SECONDS: 3600,
    DEFAULT_TIMEOUT_SECONDS: 180,
    MAX_INTEGRATION_GAP_SECONDS: 1800,
    PYTHON_REQUIREMENTS: Object.freeze([
        'aiohttp>=3.10,<4',
        'aiofiles>=24,<26',
        'paho-mqtt>=2,<3',
        'cryptography>=43,<51',
        'git+https://github.com/thomluther/anker-solix-api.git@3d58b89793f4916f38dec7256c6eb5e8d59e728c'
    ])
});
