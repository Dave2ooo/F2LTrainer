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
// Incremented every time startAutoConnectWatcher or stopAutoConnectWatcher is called;
// lets the async body detect if a newer invocation or stop has taken over after await getDevices().
let watcherGeneration = 0;

export function setUserManualDisconnect(val: boolean) {
	isUserManualDisconnect = val;
}

export function getUserManualDisconnect(): boolean {
	return isUserManualDisconnect;
}

export async function startAutoConnectWatcher(): Promise<void> {
	if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
	if (!('bluetooth' in navigator) || typeof navigator.bluetooth.getDevices !== 'function') {
		console.log('[F2LTrainer AutoConnect] Skipping: navigator.bluetooth.getDevices() is not available');
		return;
	}
	if (!bluetoothState.autoConnectEnabled) {
		console.log('[F2LTrainer AutoConnect] Skipping: auto-connect is disabled');
		return;
	}
	if (bluetoothState.isConnected || bluetoothState.isConnecting) return;
	if (isUserManualDisconnect) {
		console.log('[F2LTrainer AutoConnect] Skipping: user manually disconnected');
		return;
	}
	if (savedCubesState.cubes.length === 0) {
		console.log('[F2LTrainer AutoConnect] Skipping: no saved cubes');
		return;
	}

	// Cancel any active watcher or in-flight getDevices() call, then claim a new generation
	stopAutoConnectWatcher();
	const myGeneration = ++watcherGeneration;

	try {
		const permittedDevices = await navigator.bluetooth.getDevices();

		// A newer invocation or stopAutoConnectWatcher() took over — bail.
		if (watcherGeneration !== myGeneration) return;

		if (permittedDevices.length === 0) {
			console.log(
				'[F2LTrainer AutoConnect] Skipping: navigator.bluetooth.getDevices() returned 0 permitted devices'
			);
			return;
		}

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

		if (candidateDevices.length === 0) {
			console.log(
				'[F2LTrainer AutoConnect] Skipping: no permitted devices matched saved cubes',
				{
					permitted: permittedDevices.map((d) => ({ id: d.id, name: d.name })),
					saved: savedCubesState.cubes.map((c) => ({
						id: c.id,
						bluetoothDeviceId: c.bluetoothDeviceId,
						deviceName: c.deviceName,
						customName: c.customName
					}))
				}
			);
			return;
		}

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
					// Guard BEFORE stopping the watcher so we don't consume this device's event slot
					// while another cube is already connecting. With once:false the listener stays alive
					// and will fire again on the next advertisement if we return early here.
					if (bluetoothState.isConnected || bluetoothState.isConnecting || isUserManualDisconnect) {
						console.log('[F2LTrainer AutoConnect] Advertisement from', device.name, 'ignored (busy/manual)');
						return;
					}

					console.log('[F2LTrainer AutoConnect] Advertisement detected from:', device.name, device.id);

					// Stop all other device watchers before initiating connection
					stopAutoConnectWatcher();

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
					} catch (err: any) {
						console.warn('[F2LTrainer AutoConnect] Failed to connect on advertisement:', err);
						const isNetworkError =
							err?.name === 'NetworkError' || err?.message?.includes('Connection Error');
						if (isNetworkError) {
							// OS Bluetooth stack failed (e.g. after long idle). Don't loop — stop watching
							// and let the user reconnect manually via the button (which will open the picker).
							console.warn('[F2LTrainer AutoConnect] NetworkError – stopping watcher. Use the Connect button to reconnect.');
							bluetoothState.setErrorMessage('Auto-connect failed. Click Connect to reconnect manually.');
							bluetoothState.setIsWatchingAdvertisements(false);
							return;
						}
						// Resume watching after a cooldown if not connected
						setTimeout(() => {
							if (!bluetoothState.isConnected && !bluetoothState.isConnecting && !isUserManualDisconnect) {
								startAutoConnectWatcher();
							}
						}, 4000);
					}
				};

				// Use once:false — the guard at the top of the handler prevents acting on events
				// when already connecting. The AbortController signal cleans up all listeners
				// when stopAutoConnectWatcher() is called.
				device.addEventListener('advertisementreceived', onAdvertisement as EventListener, {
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
	watcherGeneration++;
	if (currentAbortController) {
		currentAbortController.abort();
		currentAbortController = null;
	}
	bluetoothState.setIsWatchingAdvertisements(false);
}
