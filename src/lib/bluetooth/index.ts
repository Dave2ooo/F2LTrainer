export { connectCube, connectPermittedDevice, disconnectCube } from './actions';
export {
	startAutoConnectWatcher,
	stopAutoConnectWatcher,
	setUserManualDisconnect,
	getUserManualDisconnect
} from './autoConnect.svelte';
export { bluetoothState } from './store.svelte';
export { savedCubesState } from './savedCubes.svelte';
export type { SavedCube } from './savedCubes.svelte';

export function isPersistentBluetoothSupported(): boolean {
	return (
		typeof window !== 'undefined' &&
		typeof navigator !== 'undefined' &&
		'bluetooth' in navigator &&
		typeof (navigator as any).bluetooth?.getDevices === 'function'
	);
}

export async function getPermittedBluetoothDevices(): Promise<BluetoothDevice[]> {
	if (!isPersistentBluetoothSupported()) return [];
	try {
		return await (navigator as any).bluetooth.getDevices();
	} catch {
		return [];
	}
}
