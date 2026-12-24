// LEGACY: do not rename, it would break decryption
export const LEGACY_FILE_MAGIC_V1 = 'VLT1';
export const LEGACY_FILE_MAGIC_V2 = 'VLT2';
export const FILE_MAGIC_V3 = 'VLT3';
export const LEGACY_META_MAGIC_V1 = 'VLTM';
export const META_MAGIC_V3 = 'VLM3';
export const WRAP_KEY_MAGIC = 'VLTW';

export const LEGACY_KEY_CHECK_PLAINTEXT = 'VAULTLINE_KEY_OK';
export const LEGACY_KEY_CHECK_AAD = 'VLT_CHECK';
export const LEGACY_KDF_CONTEXT_FILE = 'VLT3FILE';
export const LEGACY_KDF_CONTEXT_META = 'VLT3META';
export const LEGACY_RECOVERY_AUTH_PREFIX = 'vaultline-recovery-auth-v1:';

// Worker & state legacy compatibility constants
export const LEGACY_WORKER_SYSTEM_STATE_KEY = '_system/vaultline_backend_state_v2.json';
export const LEGACY_WORKER_CODE_PEPPER = 'vaultline-server-pepper-v2';
export const LEGACY_WORKER_HMAC_PEPPER = 'vaultline-hmac-pepper';

// Legacy local storage / IndexedDB / Host directory identifiers for one-time migration
export const LEGACY_STORAGE_PREFIX = 'vaultline_';
export const LEGACY_IDB_DB_NAME = 'vaultline_db_v1';
export const LEGACY_IDB_KEYSTORE_NAME = 'vaultline_keystore_v1';
export const LEGACY_HOST_USER_DATA_DIRS = ['vaultline-host-app', 'Vaultline Laptop', 'Vaultline'];
export const LEGACY_HOST_PHOTOS_DIR_NAME = 'Vaultline Photos';
