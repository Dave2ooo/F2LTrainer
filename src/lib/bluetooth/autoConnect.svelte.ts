/**
 * Auto-connect watcher service using Web Bluetooth watchAdvertisements().
 * Listens for BLE advertisements from previously saved cubes and connects
 * automatically in the background when the user turns a face to wake the cube.
 */

import { bluetoothState } from './store.svelte';
import { savedCubesState } from './savedCubes.svelte';
import { connectPermittedDevice } from './actions';

let currentAbortController: AbortController | null = null;
let isUserManualDisconnect = false;

export function setUserManualDisconnect(val: boolean) {
	isUserManualDisconnect = val;
}

export function getUserManualDisconnect(): boolean {
	return isUserManualDisconnect;
}

export async function startAutoConnectWatcher(): Promise<void> {
	if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
	if (!('bluetooth' in navigator) || typeof navigator.bluetooth.getDevices !== 'function') return;
	if (!bluetoothState.autoConnectEnabled) return;
	if (bluetoothState.isConnected || bluetoothState.isConnecting) return;
	if (isUserManualDisconnect) return;
	if (savedCubesState.cubes.length === 0) return;

	stopAutoConnectWatcher();

	try {
		const permittedDevices = await navigator.bluetooth.getDevices();
		if (permittedDevices.length === 0) return;

		// Filter to devices that match our saved cubes
		const candidateDevices = permittedDevices.filter((d) =>
			savedCubesState.cubes.some(
				(c) =>
					(c.bluetoothDeviceId && d.id === c.bluetoothDeviceId) ||
					(c.id && d.id === c.id) ||
					(c.deviceName && d.name === c.deviceName) ||
					(c.customName && d.name === c.customName)
			)
		);

		if (candidateDevices.length === 0) return;

		const abortController = new AbortController();
		currentAbortController = abortController;
		bluetoothState.setIsWatchingAdvertisements(true);

		// Watch all candidate devices in parallel so one unresponsive device cannot block the others
		await Promise.allSettled(
			candidateDevices.map(async (device) => {
				if (typeof device.watchAdvertisements !== 'function') {
					console.log('[F2LTrainer AutoConnect] watchAdvertisements not supported on:', device.name);
					return;
				}

				const onAdvertisement = async () => {
					console.log('[F2LTrainer AutoConnect] Advertisement detected from:', device.name, device.id);
					stopAutoConnectWatcher();

					if (bluetoothState.isConnected || bluetoothState.isConnecting || isUserManualDisconnect) {
						return;
					}

					const matchedSaved = savedCubesState.cubes.find(
						(c) =>
							(c.bluetoothDeviceId && device.id === c.bluetoothDeviceId) ||
							(c.id && device.id === c.id) ||
							(c.deviceName && device.name === c.deviceName) ||
							(c.customName && device.name === c.customName)
					);

					try {
						console.log('[F2LTrainer AutoConnect] Auto-connecting to:', device.name);
						await connectPermittedDevice(device, matchedSaved);
					} catch (err) {
						console.warn('[F2LTrainer AutoConnect] Failed to connect on advertisement:', err);
						// Resume watching after a cooldown if not connected
						setTimeout(() => {
							if (!bluetoothState.isConnected && !bluetoothState.isConnecting && !isUserManualDisconnect) {
								startAutoConnectWatcher();
							}
						}, 4000);
					}
				};

				device.addEventListener('advertisementreceived', onAdvertisement as EventListener, {
					once: true,
					signal: abortController.signal
				});

				try {
					await device.watchAdvertisements({ signal: abortController.signal });
					console.log('[F2LTrainer AutoConnect] Watching advertisements for:', device.name);
				} catch (watchErr) {
					console.warn('[F2LTrainer AutoConnect] watchAdvertisements error for:', device.name, watchErr);
				}
			})
		);
	} catch (e) {
		console.warn('[F2LTrainer AutoConnect] Error in startAutoConnectWatcher:', e);
		stopAutoConnectWatcher();
	}
}

export function stopAutoConnectWatcher(): void {
	if (currentAbortController) {
		currentAbortController.abort();
		currentAbortController = null;
	}
	bluetoothState.setIsWatchingAdvertisements(false);
}
