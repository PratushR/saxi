// Whose copies this device holds (lib/device.ts records it). Uploads check it, so one person's unsent notes or
// recordings never land in the account of someone else who signed in on the same device.
export const DEVICE_USER_KEY = "saxi-user";

/** True unless this device is known to hold someone else's data. */
export function isDeviceUser(userId: string): boolean {
  try {
    const last = localStorage.getItem(DEVICE_USER_KEY);
    return !last || last === userId;
  } catch {
    return true;
  }
}
