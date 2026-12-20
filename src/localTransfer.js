import sodium from 'libsodium-wrappers-sumo';

/**
 * Discover a paired Host on the local Wi-Fi network and authenticate
 * its identity using its paired Ed25519 signing public key.
 */
export async function discoverAndAuthenticateLocalHost({
  pairedHosts = [],
  probeLocalFn,
}) {
  await sodium.ready;
  const challenge = sodium.to_base64(sodium.randombytes_buf(24));

  for (const host of pairedHosts) {
    if (host.revoked || !host.signPublicKeyB64) continue;
    try {
      const reply = await probeLocalFn(host, challenge);
      if (!reply || !reply.reachable || !reply.signature) continue;

      const valid = sodium.crypto_sign_verify_detached(
        sodium.from_base64(reply.signature),
        new TextEncoder().encode(challenge),
        sodium.from_base64(host.signPublicKeyB64)
      );
      if (valid) {
        return { host, address: reply.address };
      }
    } catch {
      // Host not reachable on local Wi-Fi
    }
  }

  return null;
}

/**
 * Send encrypted file directly over LAN when a paired Host is on the same Wi-Fi;
 * automatically fall back to the cloud vault otherwise.
 */
export async function transferEncryptedWithFallback({
  encryptedBlob,
  sha256,
  localHost,
  directUploadFn,
  cloudUploadFn,
  onModeChange = () => {},
}) {
  if (localHost) {
    try {
      onModeChange('direct');
      await directUploadFn({ localHost, encryptedBlob, sha256 });
      return { mode: 'direct' };
    } catch {
      // Fall back to cloud vault if direct LAN transfer fails
    }
  }

  onModeChange('cloud');
  await cloudUploadFn({ encryptedBlob, sha256 });
  return { mode: 'cloud' };
}
