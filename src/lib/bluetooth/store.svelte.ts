// Core bluetooth import removed
// Move subscription types
type MoveSubscriber = {
	callback: (move: string) => void;
	priority: number; // Higher priority = takes precedence
};

let isConnected = $state(false);
let isConnecting = $state(false);
let isWatchingAdvertisements = $state(false);

const AUTO_CONNECT_STORAGE_KEY = 'f2l_bluetooth_auto_connect';
function loadAutoConnectPref(): boolean {
	if (typeof localStorage === 'undefined') return true;
	const val = localStorage.getItem(AUTO_CONNECT_STORAGE_KEY);
	return val === null ? true : val === 'true';
}

let autoConnectEnabled = $state(loadAutoConnectPref());
let deviceName = $state<string | null>(null);
let deviceId = $state<string | null>(null);
let deviceMac = $state<string | null>(null);
let batteryLevel = $state<number | null>(null);
let facelet = $state<string | null>(null);
let lastMove = $state<string | null>(null);
let moveCounter = $state(0);
let errorMessage = $state<string | null>(null);
let statusMessage = $state<string | null>(null);
const macAddressRequest = $state({
	isOpen: false,
	isWrongKey: false,
	deviceMac: null as string | null,
	defaultMac: null as string | null,
	deviceName: null as string | null,
	resolve: null as ((mac: string | undefined) => void) | null
});

let rawQuaternion = { x: 0, y: 0, z: 0, w: 1 };
let gyroSupported = $state<boolean | null>(null);

let history = $state([] as { move: string; counter: number }[]);

// Move subscribers map (id -> { callback, priority })
const moveSubscribers = new Map<string, MoveSubscriber>();

export const bluetoothState = {
	get isConnected() {
		return isConnected;
	},
	get deviceName() {
		return deviceName;
	},
	get deviceId() {
		return deviceId;
	},
	get deviceMac() {
		return deviceMac;
	},
	get batteryLevel() {
		return batteryLevel;
	},
	get facelet() {
		return facelet;
	},
	get history() {
		return history;
	},
	get lastMove() {
		return lastMove;
	},
	get moveCounter() {
		return moveCounter;
	},
	get errorMessage() {
		return errorMessage;
	},
	get statusMessage() {
		return statusMessage;
	},
	setConnected(connected: boolean) {
		isConnected = connected;
		if (connected) {
			errorMessage = null;
		} else {
			// Clear all connection-scoped state so stale values aren't shown
			// after disconnecting or before the next cube reports its own values.
			facelet = null;
			lastMove = null;
			moveCounter = 0;
			history = [];
			batteryLevel = null;
			deviceName = null;
			deviceId = null;
			deviceMac = null;
		}
	},
	setDeviceName(name: string | null) {
		deviceName = name;
	},
	setDeviceId(id: string | null) {
		deviceId = id;
	},
	setDeviceMac(mac: string | null) {
		deviceMac = mac;
	},
	setBatteryLevel(level: number | null) {
		batteryLevel = level;
	},
	setErrorMessage(msg: string | null) {
		errorMessage = msg;
	},
	setStatusMessage(msg: string | null) {
		statusMessage = msg;
	},
	get rawQuaternion() {
		return rawQuaternion;
	},
	setRawQuaternion(quat: { x: number; y: number; z: number; w: number }) {
		rawQuaternion = quat;
	},
	get gyroSupported() {
		return gyroSupported;
	},
	setGyroSupported(supported: boolean | null) {
		gyroSupported = supported;
	},
	// MAC Address Request Handling
	requestMacAddress(
		isWrongKey: boolean,
		deviceMac: string | null,
		defaultMac: string | null,
		deviceName: string | null,
		resolve: (mac: string | undefined) => void
	) {
		macAddressRequest.isOpen = true;
		macAddressRequest.isWrongKey = isWrongKey;
		macAddressRequest.deviceMac = deviceMac;
		macAddressRequest.defaultMac = defaultMac;
		macAddressRequest.deviceName = deviceName;
		macAddressRequest.resolve = resolve;
	},
	submitMacAddress(mac: string) {
		if (macAddressRequest.resolve) {
			macAddressRequest.resolve(mac);
		}
		bluetoothState.resetMacAddressRequest();
	},
	cancelMacAddressRequest() {
		if (macAddressRequest.resolve) {
			macAddressRequest.resolve(undefined);
		}
		bluetoothState.resetMacAddressRequest();
		isConnected = false;
		isConnecting = false;
	},
	resetMacAddressRequest() {
		macAddressRequest.isOpen = false;
		macAddressRequest.isWrongKey = false;
		macAddressRequest.deviceMac = null;
		macAddressRequest.defaultMac = null;
		macAddressRequest.deviceName = null;
		macAddressRequest.resolve = null;
	},
	get macAddressRequest() {
		return macAddressRequest;
	},
	setFacelet(newFacelet: string) {
		facelet = newFacelet;
	},
	pushMove(moveStr: string) {
		lastMove = moveStr;
		moveCounter++;
		history.push({ move: lastMove, counter: moveCounter });
		// keep history small
		if (history.length > 50) {
			history.shift();
		}

		// Dispatch move to highest-priority subscriber only
		if (moveSubscribers.size > 0) {
			let highestPriority = -Infinity;
			let activeSubscriber: MoveSubscriber | null = null;

			for (const subscriber of moveSubscribers.values()) {
				if (subscriber.priority > highestPriority) {
					highestPriority = subscriber.priority;
					activeSubscriber = subscriber;
				}
			}

			if (activeSubscriber) {
				activeSubscriber.callback(lastMove);
			}
		}
	},
	// Connection process state
	get isConnecting() {
		return isConnecting;
	},
	setIsConnecting(connecting: boolean) {
		isConnecting = connecting;
	},
	get isWatchingAdvertisements() {
		return isWatchingAdvertisements;
	},
	setIsWatchingAdvertisements(watching: boolean) {
		isWatchingAdvertisements = watching;
	},
	get autoConnectEnabled() {
		return autoConnectEnabled;
	},
	setAutoConnectEnabled(enabled: boolean) {
		autoConnectEnabled = enabled;
		if (typeof localStorage !== 'undefined') {
			localStorage.setItem(AUTO_CONNECT_STORAGE_KEY, String(enabled));
		}
	},
	// Move subscription methods
	subscribeToMoves(id: string, callback: (move: string) => void, priority: number) {
		moveSubscribers.set(id, { callback, priority });
	},
	unsubscribeFromMoves(id: string) {
		moveSubscribers.delete(id);
	}
};
