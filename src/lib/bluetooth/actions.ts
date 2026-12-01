import { bluetoothState } from './store.svelte';
import { savedCubesState, type SavedCube } from './savedCubes.svelte';
import { connectSmartCube, getRegisteredProtocols, type SmartCubeConnection } from 'smartcube-web-bluetooth';
import {
	startAutoConnectWatcher,
	stopAutoConnectWatcher,
	setUserManualDisconnect,
	getUserManualDisconnect
} from './autoConnect.svelte';

let activeConnection: SmartCubeConnection | null = null;
let activeSubscription: { unsubscribe(): void } | null = null;
// Tracks a recent silent-reconnect failure so a second Connect click skips
// silent reconnect and opens the browser picker immediately within the user gesture.
let lastSilentFailure: { id: string; at: number } | null = null;

function cleanupConnection() {
	if (activeSubscription) {
		activeSubscription.unsubscribe();
		activeSubscription = null;
	}
	activeConnection = null;
}

/**
 * Timeout helper to avoid hanging on sleeping BLE devices.
 */
function withTimeout<T>(
	promise: Promise<T>,
	timeoutMs: number,
	errorMsg: string,
	onTimeout?: () => void
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			try {
				onTimeout?.();
			} catch {
				/* ignore */
			}
			reject(new Error(errorMsg));
		}, timeoutMs);
		promise.then(
			(res) => {
				clearTimeout(timer);
				resolve(res);
			},
			(err) => {
				clearTimeout(timer);
				reject(err);
			}
		);
	});
}

/**
 * Configure active event subscriptions, commands, and saved state for a connected cube.
 */
async function setupActiveConnection(
	conn: SmartCubeConnection,
	savedCube?: SavedCube,
	bluetoothDeviceId?: string
) {
	cleanupConnection();
	activeConnection = conn;

	activeSubscription = conn.events$.subscribe({
		next: (event: any) => {
			if (event.type === 'MOVE') {
				bluetoothState.pushMove(event.move);
			} else if (event.type === 'FACELETS') {
				bluetoothState.setFacelet(event.facelets);
			} else if (event.type === 'BATTERY') {
				bluetoothState.setBatteryLevel(event.batteryLevel);
			} else if (event.type === 'GYRO') {
				bluetoothState.setRawQuaternion(event.quaternion);
			} else if (event.type === 'HARDWARE') {
				bluetoothState.setGyroSupported(event.gyroSupported === true);
				console.log('[F2LTrainer] Successfully connected to cube:', {
					hardwareName: event.hardwareName,
					softwareVersion: event.softwareVersion,
					hardwareVersion: event.hardwareVersion,
					productDate: event.productDate,
					gyroSupported: event.gyroSupported
				});
			} else if (event.type === 'DISCONNECT') {
				bluetoothState.setConnected(false);
				cleanupConnection();
				if (!getUserManualDisconnect() && bluetoothState.autoConnectEnabled) {
					startAutoConnectWatcher();
				}
			}
		},
		error: (err: any) => {
			console.error('[F2LTrainer] Connection error:', err);
			bluetoothState.setErrorMessage(err.toString());
			bluetoothState.setConnected(false);
			cleanupConnection();
		}
	});

	bluetoothState.setConnected(true);
	bluetoothState.setDeviceName(conn.deviceName);

	if (conn.capabilities?.hardware) {
		await conn.sendCommand({ type: 'REQUEST_HARDWARE' }).catch(console.warn);
	}
	if (conn.capabilities?.facelets) {
		await conn.sendCommand({ type: 'REQUEST_FACELETS' }).catch(console.warn);
	}
	if (conn.capabilities?.battery) {
		await conn.sendCommand({ type: 'REQUEST_BATTERY' }).catch(console.warn);
	}

	const mac = conn.deviceMAC || undefined;
	const idToSave = mac || conn.deviceName;
	bluetoothState.setDeviceId(idToSave);
	bluetoothState.setDeviceMac(mac ?? null);

	const isReconnectingSameCube = savedCube != null && idToSave === savedCube.id;
	savedCubesState.addCube(
		idToSave,
		conn.deviceName,
		isReconnectingSameCube ? savedCube.customName : undefined,
		mac,
		bluetoothDeviceId
	);

	console.log('[F2LTrainer] Successfully connected to cube:', conn.deviceName);
}

/**
 * Connect to an already-permitted BluetoothDevice directly without opening the chooser pop-up.
 */
export async function connectPermittedDevice(
	device: BluetoothDevice,
	savedCube?: SavedCube
): Promise<SmartCubeConnection> {
	if (!device) throw new Error('No BluetoothDevice provided');
	if (bluetoothState.isConnected) throw new Error('Already connected');

	setUserManualDisconnect(false);
	stopAutoConnectWatcher();

	const wasConnecting = bluetoothState.isConnecting;

	bluetoothState.setIsConnecting(true);
	bluetoothState.setErrorMessage(null);
	bluetoothState.setStatusMessage(`Reconnecting to ${savedCube?.customName || device.name || 'cube'}…`);
	console.log('[F2LTrainer] Connecting directly to permitted device:', device.name, device.id);

	try {
		if (!device.gatt) {
			throw new Error('GATT unavailable on this device');
		}

		bluetoothState.setStatusMessage('Connecting to GATT…');
		const connectGatt = () =>
			withTimeout(
				device.gatt!.connect(),
				8000,
				`Connection timed out. Turn a layer on ${savedCube?.customName || device.name || 'your cube'} to wake it up.`,
				() => {
					try {
						device.gatt?.disconnect();
					} catch {
						/* ignore */
					}
				}
			);

		let gatt = await connectGatt();

		bluetoothState.setStatusMessage('Discovering services…');
		let services: BluetoothRemoteGATTService[];
		try {
			if (!gatt.connected) {
				gatt = await connectGatt();
			}
			services = await gatt.getPrimaryServices();
		} catch (svcErr: any) {
			// After a recent disconnect, the OS BLE stack or cube may briefly drop the GATT server
			// right as connect() resolves. Retry once after a short settle delay.
			const isDisconnectedErr =
				!gatt.connected ||
				svcErr?.message?.includes('GATT Server is disconnected') ||
				svcErr?.name === 'NetworkError';
			if (!isDisconnectedErr) throw svcErr;

			console.warn('[F2LTrainer] GATT disconnected during service discovery, retrying once…', svcErr);
			await new Promise((r) => setTimeout(r, 300));
			gatt = await connectGatt();
			services = await gatt.getPrimaryServices();
		}
		const serviceUuids = new Set<string>();
		for (const s of services) {
			let u = s.uuid;
			if (/^[0-9A-Fa-f]{4}$/.exec(u)) {
				u = '0000' + u + '-0000-1000-8000-00805F9B34FB';
			}
			serviceUuids.add(u.toUpperCase());
		}

		const protocols = getRegisteredProtocols();
		if (protocols.length === 0) {
			throw new Error('No smartcube protocols registered');
		}

		const ranked = protocols.map((p) => ({
			p,
			score: p.gattAffinity(serviceUuids, device)
		}));
		const maxScore = ranked.reduce((m, r) => Math.max(m, r.score), -1);
		const protocol = maxScore > 0
			? (ranked.filter((r) => r.score === maxScore).find((r) => r.p.matchesDevice(device))?.p ??
			   ranked.find((r) => r.score === maxScore)?.p)
			: protocols.find((p) => p.matchesDevice(device));

		if (!protocol) {
			try {
				device.gatt?.disconnect();
			} catch {
				/* ignore */
			}
			throw new Error("Selected device doesn't match any registered smartcube protocol");
		}

		const macAddressProvider = async (dev: any, isFallbackCall?: boolean) => {
			const existing = savedCubesState.cubes.find((c) =>
				(dev.id && (c.bluetoothDeviceId === dev.id || c.id === dev.id)) ||
				(dev.name && (c.deviceName === dev.name || c.customName === dev.name))
			);
			if (existing?.macAddress) {
				return existing.macAddress;
			}
			if (!isFallbackCall) {
				return null;
			}
			return new Promise<string | null>((resolve) => {
				bluetoothState.requestMacAddress(!!isFallbackCall, null, null, dev.name || null, (mac) => {
					resolve(mac || null);
				});
			});
		};

		bluetoothState.setStatusMessage('Attaching protocol driver…');
		const context = {
			serviceUuids,
			enableAddressSearch: true,
			onStatus: (msg: string) => {
				bluetoothState.setStatusMessage(msg);
			}
		};

		const conn = await protocol.connect(device, macAddressProvider, context);
		await setupActiveConnection(conn, savedCube, device.id);
		return conn;
	} catch (e: any) {
		console.error('[F2LTrainer] Permitted device connection failed:', e);
		// Do NOT set errorMessage here — callers decide how to surface the error.
		throw e;
	} finally {
		if (!wasConnecting) {
			bluetoothState.setIsConnecting(false);
			bluetoothState.setStatusMessage(null);
		}
	}
}

// Expose on window for easy developer testing in browser console
if (typeof window !== 'undefined') {
	(window as any).__connectPermittedDevice = connectPermittedDevice;
}

export async function connectCube(savedCube?: SavedCube) {
	if (bluetoothState.isConnecting) return;
	if (bluetoothState.isConnected) return;

	setUserManualDisconnect(false);
	stopAutoConnectWatcher();

	bluetoothState.setIsConnecting(true);
	bluetoothState.setErrorMessage(null);
	bluetoothState.setStatusMessage(null);
	console.log('[F2LTrainer] Connecting to cube...', savedCube?.deviceName || 'new');

	try {
		const skipSilentReconnect =
			savedCube != null &&
			lastSilentFailure != null &&
			lastSilentFailure.id === savedCube.id &&
			Date.now() - lastSilentFailure.at < 30000;

		if (skipSilentReconnect) {
			console.log('[F2LTrainer] Skipping silent reconnect after recent failure – opening picker directly');
			lastSilentFailure = null;
		}

		// Step 1: Attempt silent reconnect first if savedCube is provided and getDevices() is supported
		if (
			!skipSilentReconnect &&
			savedCube &&
			typeof navigator !== 'undefined' &&
			'bluetooth' in navigator &&
			typeof navigator.bluetooth.getDevices === 'function'
		) {
			try {
				bluetoothState.setStatusMessage(`Looking for ${savedCube.customName || savedCube.deviceName}…`);
				const permittedDevices = await navigator.bluetooth.getDevices();
				const matchedDevice = permittedDevices.find(
					(d) =>
						// Match by stable browser device ID first (most reliable)
						(savedCube.bluetoothDeviceId && d.id === savedCube.bluetoothDeviceId) ||
						// Fall back to our stored hardware id (MAC for GAN/MoYu, device name for QiYi)
						(savedCube.id && d.id === savedCube.id) ||
						// Fall back to the raw BLE advertised device name
						(savedCube.deviceName && d.name === savedCube.deviceName)
						// Note: customName is NOT matched here — it's user-editable and won't match the BLE name
				);

				if (matchedDevice) {
					console.log('[F2LTrainer] Found permitted device for saved cube:', matchedDevice.name, matchedDevice.id);
					try {
						await connectPermittedDevice(matchedDevice, savedCube);
						lastSilentFailure = null;
						return; // Successfully connected silently!
					} catch (silentErr: any) {
						console.warn('[F2LTrainer] Silent reconnect to permitted device failed:', silentErr);
						lastSilentFailure = { id: savedCube.id, at: Date.now() };
						// NetworkError means the OS Bluetooth stack rejected the connection (e.g. after a long idle).
						// Fall through to the browser picker so the user can still connect via the chooser dialog.
						const isNetworkError =
							silentErr?.name === 'NetworkError' || silentErr?.message?.includes('Connection Error');
						if (!isNetworkError) {
							// For timeout / no-device errors, show a friendly hint instead of opening the picker.
							bluetoothState.setErrorMessage(
								`Could not reach ${savedCube.customName || savedCube.deviceName || 'cube'}. Turn a layer to wake it up, or click Connect again to open the Bluetooth picker.`
							);
							return;
						}
						// NetworkError: fall through to requestDevice picker below
						console.log('[F2LTrainer] NetworkError on silent reconnect – falling back to browser picker');
						bluetoothState.setStatusMessage('Opening Bluetooth picker…');
					}
				} else {
					console.log('[F2LTrainer] Saved cube not found in permitted devices, falling back to picker');
				}
			} catch (permErr) {
				console.warn('[F2LTrainer] getDevices() check failed, falling back to picker:', permErr);
			}
		}

		// Standard fallback or new cube pairing (calls requestDevice synchronously within user gesture)
		let capturedDevice: any = null;

		const conn = await connectSmartCube({
			// For migrated cubes that don't yet have deviceName stored,
			// fall back to customName (which defaults to the original device name)
			deviceName: savedCube?.deviceName ?? savedCube?.customName,
			enableAddressSearch: true,
			onStatus: (msg: string) => {
				console.log('[F2LTrainer] Status:', msg);
				bluetoothState.setStatusMessage(msg);
			},
			macAddressProvider: async (device: any, isFallbackCall?: boolean) => {
				capturedDevice = device;
				const existing = savedCubesState.cubes.find((c) =>
					(device.id && (c.bluetoothDeviceId === device.id || c.id === device.id)) ||
					(device.name && (c.deviceName === device.name || c.customName === device.name))
				);
				if (existing?.macAddress) {
					return existing.macAddress;
				}

				// If the library is just checking if we have a cached MAC (isFallbackCall = false),
				// and we don't have one, return null immediately so it can try automatic discovery.
				if (!isFallbackCall) {
					return null;
				}

				// The library failed to find the MAC automatically. Prompt the user as a last resort.
				return new Promise((resolve) => {
					bluetoothState.requestMacAddress(!!isFallbackCall, null, null, device.name || null, (mac) => {
						resolve(mac || null);
					});
				});
			}
		});

		// Resolve the browser's BluetoothDevice.id even if macAddressProvider wasn't called (e.g. QiYi)
		let resolvedBluetoothDeviceId = capturedDevice?.id;
		if (!resolvedBluetoothDeviceId && typeof navigator !== 'undefined' && 'bluetooth' in navigator) {
			try {
				const permitted = await navigator.bluetooth.getDevices?.();
				const matching = permitted?.find(
					(d) =>
						(conn.deviceName && d.name === conn.deviceName) ||
						(savedCube?.deviceName && d.name === savedCube.deviceName) ||
						(savedCube?.customName && d.name === savedCube.customName)
				);
				resolvedBluetoothDeviceId = matching?.id;
			} catch {
				// ignore
			}
		}

		await setupActiveConnection(conn, savedCube, resolvedBluetoothDeviceId);
		lastSilentFailure = null;
	} catch (e: any) {
		console.error('[F2LTrainer] Connection failed:', e);
		if (e.name === 'NotFoundError' || e.message === 'User cancelled the requestDevice() chooser.') {
			console.log('[F2LTrainer] Connection cancelled by user');
		} else if (e.name === 'SecurityError') {
			bluetoothState.setErrorMessage(
				`Could not reach ${savedCube?.customName || savedCube?.deviceName || 'cube'}. Turn a layer to wake it up, or click Connect again to open the Bluetooth picker.`
			);
		} else {
			bluetoothState.setErrorMessage(e.toString());
		}
	} finally {
		bluetoothState.setIsConnecting(false);
		bluetoothState.setStatusMessage(null);
	}
}

export async function disconnectCube() {
	console.log('[F2LTrainer] User requested disconnect');
	setUserManualDisconnect(true);
	stopAutoConnectWatcher();
	if (activeConnection) {
		try {
			await activeConnection.disconnect();
			console.log('[F2LTrainer] Disconnected successfully');
		} catch (e: any) {
			console.warn('[F2LTrainer] Disconnect error:', e);
		}
	}
	cleanupConnection();
	bluetoothState.setConnected(false);
}
