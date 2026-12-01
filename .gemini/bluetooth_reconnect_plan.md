# Web Bluetooth Silent Reconnect & Auto-Connect Implementation Plan

## 1. Overview & Background

### Context

Speedcube training platforms (such as `speedcube.quest`) can reconnect to previously paired Bluetooth smart cubes without triggering the browser's native Bluetooth device chooser pop-up on every visit.

### How It Works

1. **Persistent Permissions:** When the user pairs a cube via `navigator.bluetooth.requestDevice()`, Chromium grants persistent permission to the origin for that specific device (when `#enable-web-bluetooth-new-permissions-backend` is enabled in `chrome://flags`).
2. **Device Discovery Without Pop-up:** On subsequent visits, `navigator.bluetooth.getDevices()` returns an array of already-permitted `BluetoothDevice` objects without prompting the user.
3. **Passive Advertisement Watching:** Instead of blindly polling `.gatt.connect()` (which causes "device out of range" exceptions and drains battery), `device.watchAdvertisements()` listens for BLE beacon packets when the user wakes the cube by turning a layer.
4. **Direct GATT Connection:** Once the device is confirmed present, connecting to GATT and attaching the cube driver protocol directly bypasses `requestDevice()`.

---

## 2. Step-by-Step Implementation Plan

```mermaid
flowchart TD
    S1["Step 1: Direct Reconnect Engine"] --> S2["Step 2: One-Click Manual Reconnect"]
    S2 --> S3["Step 3: Background Advertisement Watcher"]
    S3 --> S4["Step 4: Permissions Detection & UI Helper"]
```

---

### Step 1: Core Engine – Direct Connection to a Known `BluetoothDevice`

**Objective:**
Establish a connection directly from a `BluetoothDevice` instance and attach the `smartcube-web-bluetooth` driver without invoking `navigator.bluetooth.requestDevice()`.

**Key Tasks:**

1. **Update Saved Cube Model:**
   - File: `src/lib/bluetooth/savedCubes.svelte.ts`
   - Add optional `bluetoothDeviceId?: string` property to `SavedCube` interface.
   - Update `addCube()` to persist `bluetoothDeviceId`.
2. **Implement `connectPermittedDevice(device: BluetoothDevice, savedCube?: SavedCube)`:**
   - File: `src/lib/bluetooth/actions.ts`
   - Connect GATT directly: `await device.gatt.connect()`.
   - Discover primary service UUIDs via `gatt.getPrimaryServices()`.
   - Resolve protocol driver using `getRegisteredProtocols()` from `smartcube-web-bluetooth`.
   - Call `protocol.connect(device, macProvider, context)` and attach event subscriptions to `bluetoothState`.
   - Save the browser's `device.id` into the cube entry in `savedCubesState`.

**Verification & Testing:**

- Open Chrome DevTools Console on `http://localhost:5173`.
- Run:
  ```javascript
  const [dev] = await navigator.bluetooth.getDevices();
  console.log('Permitted device:', dev);
  // Call internal connectPermittedDevice(dev)
  ```
- **Success Criteria:**
  - Cube connects immediately without any browser picker pop-up.
  - Turning cube layers updates facelets and moves in the UI.
  - `bluetoothState.isConnected` switches to `true`.

---

### Step 2: One-Click Manual Reconnect (Modal & Bluetooth Button)

**Objective:**
Allow users to click "Connect" on a saved cube or click the header Bluetooth button to reconnect silently.

**Key Tasks:**

1. **Enhance `connectCube(savedCube?: SavedCube)` in `actions.ts`:**
   - When `savedCube` is provided:
     1. Check if `navigator.bluetooth?.getDevices` exists.
     2. Query permitted devices: `const devices = await navigator.bluetooth.getDevices()`.
     3. Find matching device:
        ```typescript
        const target = devices.find(
        	(d) =>
        		(savedCube.bluetoothDeviceId && d.id === savedCube.bluetoothDeviceId) ||
        		(savedCube.deviceName && d.name === savedCube.deviceName)
        );
        ```
     4. If found, call `connectPermittedDevice(target, savedCube)`.
     5. If not found or if silent connection fails, gracefully fall back to the standard `connectSmartCube()` picker dialog.
2. **Handle Cube Unreachable / Sleep State:**
   - If GATT connection times out (cube turned off or asleep), show a clear status/toast:
     _"Could not reach [Cube Name]. Turn a layer to wake it up."_
3. **Keep "Connect New Cube" untouched:**
   - "Connect New Cube" in `BluetoothModal.svelte` continues to always open the browser chooser dialog.

**Verification & Testing:**

1. Disconnect an existing cube.
2. Open `BluetoothModal.svelte` and click "Connect" next to the saved cube.
   - **Expected:** Connects instantly without any browser picker modal.
3. Click "Connect New Cube" in the modal.
   - **Expected:** Browser chooser pop-up opens normally for pairing new devices.
4. Turn off cube or let it sleep, then click "Connect".
   - **Expected:** Fails gracefully with a clear message, without hanging indefinitely.
5. Click the header `BluetoothButton.svelte` when disconnected.
   - **Expected:** Silently connects to the latest saved cube.

---

### Step 3: Background Advertisement Watcher (Passive Auto-Connect)

**Objective:**
Automatically connect in the background the moment the user turns a face on their physical cube.

**Key Tasks:**

1. **Create Auto-Connect Watcher Service:**
   - File: `src/lib/bluetooth/autoConnect.svelte.ts` (or integrated in `actions.ts`)
   - Functions: `startAutoConnectWatcher()`, `stopAutoConnectWatcher()`.
   - Logic:
     - Check if auto-connect is enabled, no cube is connected, and saved cubes exist.
     - Call `getDevices()` and match against saved cubes.
     - Call `device.watchAdvertisements({ signal: abortController.signal })`.
     - When `advertisementreceived` fires:
       - Abort advertisement watch.
       - Connect via `connectPermittedDevice(device)`.
     - On disconnect event, automatically restart the advertisement watcher.
2. **Add User Preference Toggle:**
   - File: `src/lib/components/Modals/BluetoothModal.svelte`
   - Add setting toggle: _"Auto-connect to nearby saved cubes"_ (persisted in localStorage / user settings, defaults to `true`).

**Verification & Testing:**

1. Ensure the cube is disconnected and asleep/idle.
2. Refresh the F2L Trainer page.
3. Do not click any buttons on screen.
4. Turn a face on your physical cube.
5. **Expected:** Within 1–2 seconds, the header Bluetooth button turns green and the cube is connected automatically.
6. Toggle off "Auto-connect to saved cubes" in modal; verify watcher stops and does not auto-connect.

---

### Step 4: Browser Capability Detection & Helper Tip

**Objective:**
Detect if the browser supports persistent permissions and guide users who haven't enabled the flag yet.

**Key Tasks:**

1. **Add Support Detector:**
   - Check `isPersistentBluetoothSupported()`: verifies `navigator.bluetooth?.getDevices`.
   - Check if `savedCubes.length > 0` but `getDevices()` returns `[]` on page load (indicates permissions were not persisted).
2. **Display Helper Callout in `BluetoothModal.svelte`:**
   - Show a dismissible tip when persistent permissions are not functioning:
     > _"Tip: Want one-click reconnection without the pop-up? Enable `#enable-web-bluetooth-new-permissions-backend` in `chrome://flags`."_

**Verification & Testing:**

1. Test on a browser session where the flag is disabled or no permissions exist:
   - Banner displays helpful guidance.
2. Test on a browser where the flag is enabled and devices are remembered:
   - Banner is hidden or displays a subtle "One-click reconnect ready" indicator.

---

## 3. Progress Checklist

- [x] **Step 1:** Core Engine (`connectPermittedDevice` & `bluetoothDeviceId` tracking)
- [x] **Step 2:** One-Click Manual Reconnect (`connectCube` enhancements & timeouts)
- [x] **Step 3:** Background Advertisement Watcher (`watchAdvertisements` & UI toggle)
- [x] **Step 4:** Capability Detection & Modal Helper Callout
