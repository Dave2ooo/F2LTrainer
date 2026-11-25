<script lang="ts">
	import { tick } from 'svelte';
	import { Button, Spinner, Input, Toggle } from 'flowbite-svelte';
	import Modal from '../Modal.svelte';
	import RemoveCubeModal from './RemoveCubeModal.svelte';
	import { Bluetooth, Plus, Trash2, Pencil, Check, X, Info, Copy } from '@lucide/svelte';
	import FeedbackModal from './FeedbackModal.svelte';
	import { bluetoothState } from '$lib/bluetooth/store.svelte';
	import { savedCubesState } from '$lib/bluetooth/savedCubes.svelte';
	import TwistyPlayer from '../TwistyPlayer.svelte';
	import type { TwistyPlayerElement } from '$lib/types/twisty';

	import MacAddressModal from './MacAddressModal.svelte';
	import {
		connectCube,
		disconnectCube,
		startAutoConnectWatcher,
		stopAutoConnectWatcher,
		setUserManualDisconnect,
		isPersistentBluetoothSupported,
		getPermittedBluetoothDevices
	} from '$lib/bluetooth';

	let { open = $bindable(false) } = $props();

	let twistyPlayerComponent = $state<TwistyPlayer | null>(null);
	let enableModalGyro = $state(false);

	let showFlagTip = $state(false);
	let isTipDismissed = $state(
		typeof localStorage !== 'undefined'
			? localStorage.getItem('f2l_dismissed_bt_flag_tip') === 'true'
			: false
	);
	let copiedFlag = $state<'chrome' | 'edge' | null>(null);

	const CHROME_FLAG_URL = 'chrome://flags/#enable-web-bluetooth-new-permissions-backend';
	const EDGE_FLAG_URL = 'edge://flags/#enable-experimental-web-platform-features';
	const DISMISSED_TIP_KEY = 'f2l_dismissed_bt_flag_tip';

	async function checkFlagPersistenceTip() {
		if (typeof window === 'undefined') return;

		// Only relevant if the user has saved cubes
		if (savedCubesState.cubes.length === 0) {
			showFlagTip = false;
			return;
		}

		// Check if getDevices is missing
		if (!isPersistentBluetoothSupported()) {
			showFlagTip = !isTipDismissed;
			return;
		}

		try {
			const devices = await getPermittedBluetoothDevices();
			// If getDevices returns empty even though cubes are saved, permissions were not persisted
			const needsFlag = devices.length === 0;
			showFlagTip = needsFlag && !isTipDismissed;
		} catch {
			showFlagTip = false;
		}
	}

	function dismissFlagTip() {
		showFlagTip = false;
		isTipDismissed = true;
		if (typeof localStorage !== 'undefined') {
			localStorage.setItem(DISMISSED_TIP_KEY, 'true');
		}
	}

	function openFlagTip() {
		showFlagTip = true;
		isTipDismissed = false;
		if (typeof localStorage !== 'undefined') {
			localStorage.removeItem(DISMISSED_TIP_KEY);
		}
	}

	async function copyFlagUrl(url: string, key: 'chrome' | 'edge') {
		try {
			await navigator.clipboard.writeText(url);
			copiedFlag = key;
			setTimeout(() => {
				copiedFlag = null;
			}, 2000);
		} catch {
			// fallback
		}
	}

	let editingCubeId = $state<string | null>(null);
	let editingCubeName = $state('');
	let nameInputEl = $state<HTMLInputElement | null>(null);
	let removeCubeModal: RemoveCubeModal;
	let feedbackModal: FeedbackModal;

	const SUBSCRIBER_ID = 'bluetooth-modal';
	const SUBSCRIBER_PRIORITY = 100; // High priority - takes precedence over training view

	// Handle incoming moves from subscription
	function handleMove(move: string) {
		if (twistyPlayerComponent) {
			const el = twistyPlayerComponent.getElement() as TwistyPlayerElement;
			if (el && el.experimentalAddMove) {
				try {
					const m = move.trim();
					if (m) {
						el.experimentalAddMove(m);
					}
				} catch (e) {
					console.warn('Failed to apply move:', move, e);
				}
			}
		}
	}

	// Subscribe when modal opens, unsubscribe when it closes
	$effect(() => {
		if (open) {
			checkFlagPersistenceTip();
			bluetoothState.subscribeToMoves(SUBSCRIBER_ID, handleMove, SUBSCRIBER_PRIORITY);
			return () => {
				bluetoothState.unsubscribeFromMoves(SUBSCRIBER_ID);
			};
		}
	});

	// Clear TwistyPlayer when modal opens
	$effect(() => {
		if (twistyPlayerComponent && open) {
			const el = twistyPlayerComponent.getElement() as TwistyPlayerElement;
			if (el) {
				// Clear any case-specific setup
				el.experimentalSetupAlg = '';
				el.alg = '';
				el.jumpToStart();
			}
		}
	});

	async function onConnect() {
		await connectCube();
	}

	async function onConnectSaved(deviceId: string) {
		const cube = savedCubesState.getCube(deviceId);
		if (cube) {
			await connectCube(cube);
		}
	}

	async function onDisconnect() {
		await disconnectCube();
	}

	function onSync() {
		if (twistyPlayerComponent) {
			const el = twistyPlayerComponent.getElement() as TwistyPlayerElement;
			if (el) {
				el.experimentalSetupAlg = '';
				el.alg = '';
				el.jumpToStart();
			}
		}
	}

	function onToggleAutoConnect(enabled: boolean) {
		bluetoothState.setAutoConnectEnabled(enabled);
		if (enabled) {
			setUserManualDisconnect(false);
			startAutoConnectWatcher();
		} else {
			stopAutoConnectWatcher();
		}
	}

	async function onRemoveCube(deviceId: string) {
		const cube = savedCubesState.getCube(deviceId);
		if (!cube || !removeCubeModal) return;

		const confirmed = await removeCubeModal.confirm(cube.customName);
		if (confirmed) {
			savedCubesState.removeCube(deviceId);
		}
	}

	function startEditingCube(deviceId: string) {
		const cube = savedCubesState.getCube(deviceId);
		if (cube) {
			editingCubeId = deviceId;
			editingCubeName = cube.customName;
			tick().then(() => {
				if (nameInputEl) {
					nameInputEl.focus();
					nameInputEl.select();
				}
			});
		}
	}

	function saveEditCube() {
		if (!editingCubeId) return;

		const trimmedName = editingCubeName.trim();
		if (!trimmedName) {
			// Don't allow empty names - revert to original
			cancelEditCube();
			return;
		}

		savedCubesState.renameCube(editingCubeId, trimmedName);
		editingCubeId = null;
		editingCubeName = '';
	}

	function cancelEditCube() {
		editingCubeId = null;
		editingCubeName = '';
	}

	// Returns true for any error that means Web Bluetooth isn't available in this browser/platform.
	function isBluetoothUnsupportedError(msg: string): boolean {
		return (
			msg === 'Web Bluetooth API is not available in this browser' ||
			// WebKit (Safari / all iOS browsers): "undefined is not an object (evaluating 'navigator.bluetooth.requestDevice')"
			msg.includes('navigator.bluetooth') ||
			msg.includes('navigator.bluetooth.requestDevice')
		);
	}

	function formatDate(timestamp: number): string {
		const date = new Date(timestamp);
		const now = new Date();
		const diffMs = now.getTime() - date.getTime();
		const diffMins = Math.floor(diffMs / 60000);
		const diffHours = Math.floor(diffMs / 3600000);
		const diffDays = Math.floor(diffMs / 86400000);

		if (diffMins < 1) return 'Just now';
		if (diffMins < 60) return `${diffMins}m ago`;
		if (diffHours < 24) return `${diffHours}h ago`;
		if (diffDays < 7) return `${diffDays}d ago`;
		return date.toLocaleDateString();
	}
</script>

<Modal bind:open title="Bluetooth Cube" size="md">
	<div class="flex flex-col gap-4 py-4">
		<!-- Top section: TwistyPlayer when connected, Bluetooth icon when not -->
		{#if bluetoothState.isConnected}
			<div class="flex flex-col items-center gap-2">
				<div class="mx-auto h-48 w-48">
					<TwistyPlayer
						side="right"
						crossColor="yellow"
						frontColor="green"
						stickering="fully"
						customAlgorithm={{ left: '', right: '' }}
						algorithmSelection={{ left: null, right: null }}
						controlPanel="none"
						experimentalDragInput="auto"
						showVisibilityToggle={false}
						class="h-full w-full"
						bind:this={twistyPlayerComponent}
						tempoScale={5}
						enableGyroOverride={enableModalGyro}
					/>
				</div>
				<div
					class="flex w-full flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 sm:flex-row sm:divide-x sm:divide-gray-200 dark:border-gray-700 dark:bg-gray-800 dark:sm:divide-gray-700"
				>
					<div class="flex flex-1 items-center gap-3 sm:px-2">
						<Button color="gray" outline size="xs" class="shrink-0" onclick={onSync}>Reset</Button>
						<div class="flex flex-col text-left">
							<span class="text-sm font-semibold leading-tight text-gray-900 dark:text-white"
								>Reset Stickering</span
							>
							<span class="text-xs text-gray-500 dark:text-gray-400">
								Reset to solved state. For testing only.
							</span>
						</div>
					</div>

					{#if bluetoothState.gyroSupported}
						<div class="h-px w-full bg-gray-200 sm:hidden dark:bg-gray-700"></div>
						<div class="flex flex-1 items-center gap-3 sm:px-2">
							<Toggle bind:checked={enableModalGyro} color="blue" class="shrink-0" />
							<div class="flex flex-col text-left">
								<span class="text-sm font-semibold leading-tight text-gray-900 dark:text-white"
									>Gyroscope</span
								>
								<span class="text-xs text-gray-500 dark:text-gray-400">
									For testing only. Enable it in Session Settings for training.
								</span>
							</div>
						</div>
					{/if}
				</div>
			</div>
		{:else}
			<div class="flex flex-col items-center gap-2 text-gray-500 dark:text-gray-400">
				<Bluetooth class="size-16" />
				<p class="text-lg font-semibold">Not Connected</p>
			</div>
		{/if}

		<!-- Saved cubes list (always visible) -->
		{#if savedCubesState.cubes.length > 0}
			<div class="flex flex-col gap-2">
				<h3 class="text-sm font-semibold text-gray-900 dark:text-white">
					Saved Cubes ({savedCubesState.cubes.length})
				</h3>
				<div class="flex flex-col gap-2">
					{#each savedCubesState.cubes as cube (cube.id)}
						{@const isConnectedCube =
							bluetoothState.isConnected && bluetoothState.deviceId === cube.id}
						<div
							class="flex items-center gap-2 rounded-lg border p-3"
							class:border-green-500={isConnectedCube}
							class:bg-green-50={isConnectedCube}
							class:dark:bg-green-950={isConnectedCube}
							class:border-gray-200={!isConnectedCube}
							class:dark:border-gray-700={!isConnectedCube}
						>
							{#if editingCubeId === cube.id}
								<input
									bind:this={nameInputEl}
									bind:value={editingCubeName}
									maxlength={40}
									class="flex-1 rounded-lg border border-gray-300 bg-gray-50 p-2 text-sm text-gray-900 focus:border-blue-500 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:placeholder-gray-400 dark:focus:border-blue-500 dark:focus:ring-blue-500"
								/>
								<Button size="xs" color="green" onclick={saveEditCube}>
									<Check class="size-4" />
								</Button>
								<Button size="xs" color="gray" outline onclick={cancelEditCube}>
									<X class="size-4" />
								</Button>
							{:else}
								<div class="flex min-w-0 flex-1 flex-col">
									<p class="truncate font-semibold text-gray-900 dark:text-white">
										{cube.customName}
									</p>
									<div
										class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500 dark:text-gray-400"
									>
										<span class="whitespace-nowrap">{formatDate(cube.lastConnected)}</span>
										{#if cube.macAddress}
											<span>•</span>
											<span class="font-mono text-xs whitespace-nowrap">{cube.macAddress}</span>
										{/if}
										{#if isConnectedCube && bluetoothState.batteryLevel !== null}
											<span>•</span>
											<span class="whitespace-nowrap text-green-600 dark:text-green-400"
												>{bluetoothState.batteryLevel}%</span
											>
										{/if}
									</div>
								</div>
								<div class="flex shrink-0 items-center gap-2">
									{#if isConnectedCube}
										<Button size="sm" color="red" onclick={onDisconnect}>Disconnect</Button>
									{:else}
										<Button
											size="sm"
											color="blue"
											onclick={() => onConnectSaved(cube.id)}
											disabled={bluetoothState.isConnecting || bluetoothState.isConnected}
										>
											Connect
										</Button>
									{/if}
									<Button size="xs" color="gray" outline onclick={() => startEditingCube(cube.id)}>
										<Pencil class="size-4" />
									</Button>
									<Button
										size="xs"
										color="red"
										onclick={() => onRemoveCube(cube.id)}
										disabled={isConnectedCube}
									>
										<Trash2 class="size-4" />
									</Button>
								</div>
							{/if}
						</div>
					{/each}
				</div>
			</div>
		{/if}

		<!-- Auto-connect section with integrated setup tip -->
		{#if savedCubesState.cubes.length > 0}
			<div
				class="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-700 dark:bg-gray-800"
			>
				<!-- Top row: Toggle & Label -->
				<div class="flex items-center justify-between gap-2">
					<div class="flex flex-col text-left">
						<span class="text-sm font-semibold text-gray-900 dark:text-white"
							>Auto-connect to nearby cubes</span
						>
						<span class="text-xs text-gray-500 dark:text-gray-400">
							Connects automatically when you turn a saved cube
						</span>
					</div>
					<Toggle
						checked={bluetoothState.autoConnectEnabled}
						onchange={(e) => onToggleAutoConnect((e.target as HTMLInputElement).checked)}
						color="blue"
						class="shrink-0"
					/>
				</div>

				<!-- Inside: Expanded tip or collapsed link -->
				{#if showFlagTip}
					<div
						class="relative rounded-lg border border-blue-200 bg-blue-100/60 p-3 text-xs text-blue-900 dark:border-blue-800/80 dark:bg-blue-950/70 dark:text-blue-200"
					>
						<button
							type="button"
							class="absolute top-2 right-2 cursor-pointer text-blue-500 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-200"
							onclick={dismissFlagTip}
							aria-label="Minimize tip"
							title="Minimize"
						>
							<X class="size-4" />
						</button>
						<div class="flex items-start gap-2 pr-5">
							<Info class="mt-0.5 size-4 shrink-0 text-blue-600 dark:text-blue-400" />
							<div class="flex flex-col gap-2 text-left">
								<p class="font-semibold text-blue-950 dark:text-blue-100">
									Enable One-Click Reconnect (No Pop-ups)
								</p>
								<p class="leading-relaxed text-blue-900/90 dark:text-blue-200/90">
									By default, desktop browsers ask for permission on each visit. To enable persistent reconnection:
								</p>

								<!-- Google Chrome instructions -->
								<div class="flex flex-col gap-1 rounded bg-white/60 p-2 dark:bg-blue-900/40">
									<span class="font-semibold text-blue-950 dark:text-blue-100">Google Chrome</span>
									<div class="flex flex-wrap items-center gap-1.5">
										<code
											class="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[11px] text-blue-900 select-all dark:bg-black/40 dark:text-blue-200"
										>
											{CHROME_FLAG_URL}
										</code>
										<Button
											size="xs"
											color="blue"
											class="px-2 py-0.5 text-[11px] shrink-0"
											onclick={() => copyFlagUrl(CHROME_FLAG_URL, 'chrome')}
										>
											{#if copiedFlag === 'chrome'}
												<Check class="mr-1 size-3" /> Copied!
											{:else}
												<Copy class="mr-1 size-3" /> Copy
											{/if}
										</Button>
									</div>
									<span class="text-[10px] text-blue-700 dark:text-blue-300"
										>Set to <strong>Enabled</strong> and relaunch.</span
									>
								</div>

								<!-- Microsoft Edge instructions -->
								<div class="flex flex-col gap-1 rounded bg-white/60 p-2 dark:bg-blue-900/40">
									<span class="font-semibold text-blue-950 dark:text-blue-100">Microsoft Edge</span>
									<div class="flex flex-wrap items-center gap-1.5">
										<code
											class="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[11px] text-blue-900 select-all dark:bg-black/40 dark:text-blue-200"
										>
											{EDGE_FLAG_URL}
										</code>
										<Button
											size="xs"
											color="blue"
											class="px-2 py-0.5 text-[11px] shrink-0"
											onclick={() => copyFlagUrl(EDGE_FLAG_URL, 'edge')}
										>
											{#if copiedFlag === 'edge'}
												<Check class="mr-1 size-3" /> Copied!
											{:else}
												<Copy class="mr-1 size-3" /> Copy
											{/if}
										</Button>
									</div>
									<span class="text-[10px] text-blue-700 dark:text-blue-300"
										>Set to <strong>Enabled</strong> and relaunch.</span
									>
								</div>
							</div>
						</div>
					</div>
				{:else}
					<!-- Collapsed permanent link inside the container -->
					<div class="border-t border-gray-200/80 pt-2 text-left dark:border-gray-700/80">
						<button
							type="button"
							class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-blue-600 hover:underline dark:text-blue-400"
							onclick={openFlagTip}
						>
							<Info class="size-3.5" />
							<span>How to enable one-click reconnect (Chrome & Edge)</span>
						</button>
					</div>
				{/if}
			</div>
		{/if}

		<!-- Error messages -->
		{#if bluetoothState.errorMessage}
			{#if isBluetoothUnsupportedError(bluetoothState.errorMessage)}
				<div class="text-center text-sm">
					<p class="mb-1 text-red-500">Web Bluetooth is not supported in this browser.</p>
					<div class="mt-1 space-y-1 text-gray-500 dark:text-gray-400">
						<p>
							<strong>Mac / Windows / Android:</strong> Please use
							<a
								href="https://www.google.com/chrome/"
								target="_blank"
								rel="noopener noreferrer"
								class="underline hover:text-gray-700 dark:hover:text-gray-300">Google Chrome</a
							>
							or
							<a
								href="https://www.microsoft.com/edge"
								target="_blank"
								rel="noopener noreferrer"
								class="underline hover:text-gray-700 dark:hover:text-gray-300">Microsoft Edge</a
							>.
						</p>
						<p>
							<strong>iPhone / iPad:</strong> iOS restricts Bluetooth access in all browsers.
							Install
							<a
								href="https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055"
								target="_blank"
								rel="noopener noreferrer"
								class="underline hover:text-gray-700 dark:hover:text-gray-300"
								>Bluefy – Web BLE Browser</a
							>
							from the App Store and open this page there.
						</p>
					</div>
				</div>
			{:else}
				<p class="text-center text-sm text-red-500">
					{bluetoothState.errorMessage}
					<Button
						color={'none' as any}
						type="button"
						class="ml-1 p-0 font-semibold underline hover:text-red-700"
						onclick={() => feedbackModal.openModal(bluetoothState.errorMessage ?? undefined)}
					>
						Report this issue
					</Button>
				</p>
			{/if}
		{/if}

		<!-- Connect new cube button -->
		<Button
			color="gray"
			outline
			size="sm"
			class="w-full"
			onclick={onConnect}
			disabled={bluetoothState.isConnecting || bluetoothState.isConnected}
		>
			{#if bluetoothState.isConnecting}
				<Spinner class="mr-2" size="4" />{bluetoothState.statusMessage || 'Connecting...'}
			{:else}
				<Plus class="mr-2 size-4" />
				Connect New Cube
			{/if}
		</Button>
	</div>
</Modal>

<RemoveCubeModal bind:this={removeCubeModal} />
<FeedbackModal bind:this={feedbackModal} />
<MacAddressModal />
