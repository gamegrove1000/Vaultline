export const ITEM_STATUSES = {
  UPLOADING: 'uploading',
  VAULT_ONLY: 'vault only',
  VAULT_AND_HOST: 'vault and host',
  HOST_ONLY: 'host only',
};

const STATUS_ICONS = {
  [ITEM_STATUSES.UPLOADING]: '⬆️',
  [ITEM_STATUSES.VAULT_ONLY]: '☁️',
  [ITEM_STATUSES.VAULT_AND_HOST]: '☁️💻',
  [ITEM_STATUSES.HOST_ONLY]: '💻',
};

export function getStatusBadge(status) {
  const normalized = STATUS_ICONS[status] ? status : ITEM_STATUSES.VAULT_ONLY;
  return `${STATUS_ICONS[normalized]} ${normalized}`;
}
