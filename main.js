import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from '@pixiv/three-vrm-animation';
import { LightingController } from './js/core/lighting.js';
import { RoomEnvironment } from './js/core/scene.js';
import { PerformanceManager } from './js/core/performance.js';
import { CharacterController } from './js/character/character-controller.js';
import { PersonalityManager } from './js/ai/personality.js';
import { MemoryStore } from './js/ai/memory.js';
import { GroqClient } from './js/ai/groq-client.js';
import { MicrophoneController } from './js/voice/microphone.js';
import { LipSyncController } from './js/voice/lip-sync.js';
import { TTSController } from './js/voice/tts.js';
import { ChatUIController } from './js/ui/chat.js';
import { VRMStorage } from './js/core/vrm-storage.js';

// ==========================================
// 1. STATE & DOM REFERENCES
// ==========================================
const DEFAULT_HIKARI_URL = 'https://piyankar2008-ux.github.io/models/hikari.vrm';
const ROOM_MODE_KEY = 'hikari_dark_studio_mode_v1';

// Detect mobile local preview server (Acode / AWebServer) vs hosted or bundled APK/ZIP
const IS_LOCAL_DEV_SERVER =
  window.location.hostname === 'localhost' ||
  window.location.hostname === '127.0.0.1';

const startupParams = new URLSearchParams(window.location.search);
const isOverlayMode = startupParams.get('overlay') === '1';

const container = document.getElementById('canvas-container');
const fileInput = document.getElementById('vrm-upload');
const btnDayNight = document.getElementById('btn-day-night');
const btnAutoIdle = document.getElementById('btn-auto-idle');
const btnResetCam = document.getElementById('btn-reset-cam');
const btnToggleRoom = document.getElementById('btn-toggle-room');
const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const fpsBadge = document.getElementById('fps-badge');
const controlDock = document.getElementById('control-dock');
const actionPills = document.querySelectorAll('.action-pill');

const loaderOverlay = document.getElementById('loader-overlay');
const loaderSpinner = document.getElementById('loader-spinner');
const loaderMessage = document.getElementById('loader-message');
const progressFill = document.getElementById('progress-fill');
const btnCloseError = document.getElementById('btn-close-error');

let isDarkStudio = localStorage.getItem(ROOM_MODE_KEY) === 'true';

let currentVRM = null;
let characterController = null;
let contactShadow = null;
let currentObjectURL = null;
let isPageVisible = !document.hidden;
let characterMetrics = { height: 1.5, eyeHeight: 1.25, chestHeight: 0.95 };

const clock = new THREE.Clock();
const raycaster = new THREE.Raycaster();
const tapPointer = new THREE.Vector2();
let downPos = { x: 0, y: 0, time: 0 };

// ==========================================
// 2. RENDERER, SCENE, CAMERA & CONTROLS
// ==========================================
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: isOverlayMode,
  powerPreference: 'high-performance'
});

renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();

if (isOverlayMode) {
  renderer.setClearColor(0x000000, 0);
  scene.background = null;
  scene.fog = null;
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
} else {
  scene.background = new THREE.Color(isDarkStudio ? 0x050608 : 0xdbeafe);
  scene.fog = isDarkStudio ? null : new THREE.Fog(0xdbeafe, 7, 18);
}

const camera = new THREE.PerspectiveCamera(
  38,
  window.innerWidth / window.innerHeight,
  0.1,
  30
);
const defaultCamPos = new THREE.Vector3(0, 1.32, 1.9);
const defaultTarget = new THREE.Vector3(0, 1.02, 0);
camera.position.copy(defaultCamPos);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(defaultTarget);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.minDistance = 0.7;
controls.maxDistance = 5.5;
controls.maxPolarAngle = Math.PI * 0.49;
controls.minPolarAngle = Math.PI * 0.15;
controls.update();

// ==========================================
// 3. COZY ROOM, LIGHTING & PERFORMANCE MANAGER
// ==========================================
const lightingController = new LightingController(scene);
const roomEnv = new RoomEnvironment(scene);
const perfManager = new PerformanceManager({
  renderer,
  camera,
  lightingController,
  fpsBadgeEl: fpsBadge
});

lightingController.registerMaterials({
  windowMaterial: roomEnv.windowMaterial,
  lampBulbMaterial: roomEnv.lampBulbMaterial
});

contactShadow = new THREE.Mesh(
  new THREE.CircleGeometry(0.32, 24),
  new THREE.MeshBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.22 })
);
contactShadow.rotation.x = -Math.PI / 2;
contactShadow.position.y = 0.004;
scene.add(contactShadow);

function applyRoomMode(darkMode) {
  isDarkStudio = Boolean(darkMode);
  try {
    localStorage.setItem(ROOM_MODE_KEY, String(isDarkStudio));
  } catch {}

  const hideRoom = isDarkStudio || isOverlayMode;

  if (roomEnv?.group) {
    roomEnv.group.visible = !hideRoom;
  } else if (roomEnv?.roomGroup) {
    roomEnv.roomGroup.visible = !hideRoom;
  } else {
    scene.children.forEach((child) => {
      if (child !== currentVRM?.scene && child !== contactShadow && !child.isLight) {
        child.visible = !hideRoom;
      }
    });
  }

  if (contactShadow) {
    contactShadow.visible = !hideRoom;
  }

  if (isOverlayMode) {
    scene.background = null;
    scene.fog = null;
    return;
  }

  const roomIco = document.getElementById('room-mode-ico');
  const roomLabel = document.getElementById('room-mode-label');

  if (isDarkStudio) {
    scene.background = new THREE.Color(0x050608);
    scene.fog = null;
    if (btnToggleRoom) {
      btnToggleRoom.title = 'Switch to Cozy Room';
      if (roomIco) roomIco.textContent = '🏠';
      if (roomLabel) roomLabel.textContent = 'Cozy Room';
    }
  } else {
    const isNight = lightingController?.isNight || false;
    const bgHex = isNight ? 0x0f172a : 0xdbeafe;
    scene.background = new THREE.Color(bgHex);
    scene.fog = new THREE.Fog(bgHex, 7, 18);
    if (btnToggleRoom) {
      btnToggleRoom.title = 'Switch to Dark Theme (Fast FPS)';
      if (roomIco) roomIco.textContent = '🌑';
      if (roomLabel) roomLabel.textContent = 'Dark Theme';
    }
  }
}

// ==========================================
// 4. AI, MEMORY, VOICE & UI CONTROLLERS
// ==========================================
const memoryStore = new MemoryStore();
const vrmStorage = new VRMStorage();

const personalityManager = new PersonalityManager();
const groqClient = new GroqClient(personalityManager, memoryStore);
const lipSyncController = new LipSyncController();

let chatUI = null;

const ttsController = new TTSController({
  groqClient,
  lipSync: lipSyncController,
  onSpeakingChange: (speaking) => {
    if (chatUI) chatUI.setSpeakingUI(speaking);
    if (characterController) {
      characterController.autonomous.setSpeaking(speaking);
    }
  }
});

const micController = new MicrophoneController({
  onStateChange: (listening, interim) => {
    if (chatUI) chatUI.setListeningUI(listening, interim);
  },
  onTranscript: (spokenText) => {
    if (chatUI) chatUI.handleSend(spokenText);
  },
  onError: (errMsg) => {
    if (chatUI) {
      chatUI.appendMessage('system', errMsg);
    }
  }
});

chatUI = new ChatUIController({
  groqClient,
  personality: personalityManager,
  memoryStore,
  micController,
  ttsController,
  perfManager,
  onUserInteraction: (cooldown) => {
    if (characterController) {
      characterController.autonomous.notifyUserInteraction(cooldown);
    }
  },
  onAIResponse: (aiData, isPending) => {
    if (!characterController) return;
    characterController.autonomous.notifyUserInteraction(8.0);
    characterController.setEmotion(aiData.emotion, aiData.intensity, false);

    if (!isPending && aiData.action && aiData.action !== 'none') {
      playActionSmart(aiData.action, { force: true });
    }
  }
});

chatUI.restoreHistory();

// ==========================================
// 5. ROOM INTERACTIONS
// ==========================================
function handleToggleDayNight() {
  const isNight = lightingController.toggleDayNight();
  const dayNightIco = btnDayNight?.querySelector('.rail-ico');
  const dayNightLabel = btnDayNight?.querySelector('span:last-child');

  if (dayNightIco) dayNightIco.textContent = isNight ? '🌙' : '☀️';
  if (dayNightLabel) dayNightLabel.textContent = isNight ? 'Night' : 'Day';

  if (isOverlayMode) {
    scene.background = null;
    scene.fog = null;
  } else if (isDarkStudio) {
    scene.background = new THREE.Color(0x050608);
    scene.fog = null;
  }

  if (characterController) {
    characterController.autonomous.notifyUserInteraction(6.0);
    characterController.setEmotion(isNight ? 'curious' : 'happy', 0.55, false);
    const msg = isDarkStudio
      ? (isNight ? 'Dark studio night mood is on!' : 'Dark studio bright mood is on!')
      : (isNight ? 'Cozy night lighting is on!' : 'Sunny day lighting is on!');
    chatUI.showSpeechBubble(msg, isNight ? 'curious' : 'happy', 'nod');
  }
}

function handleRoomObjectClicked(interactId) {
  if (interactId === 'window') {
    handleToggleDayNight();
    return;
  }

  if (interactId === 'lamp') {
    const lampOn = lightingController.toggleLamp();
    if (characterController) {
      characterController.autonomous.notifyUserInteraction(6.0);
      characterController.setEmotion('happy', 0.55, false);
      characterController.playAction('nod', { force: true });
      chatUI.showSpeechBubble(
        lampOn ? 'I turned the desk lamp on for us.' : 'Turned the desk lamp off.',
        'happy',
        'nod'
      );
    }
    return;
  }

  if (!characterController) return;

  if (interactId === 'chair') {
    characterController.goToChairAndSit();
    chatUI.showSpeechBubble('Walking over to take a seat on the chair!', 'happy', 'walk');
  } else if (interactId === 'bookshelf') {
    characterController.moveToSpot('bookshelf');
    characterController.setEmotion('curious', 0.7, false);
    chatUI.showSpeechBubble('Let me check what books are on the shelf...', 'curious', 'walk');
  } else if (interactId === 'plant') {
    characterController.setEmotion('happy', 0.55, false);
    playActionSmart('wave', { force: true });
    chatUI.showSpeechBubble('The little potted plant is looking super healthy!', 'happy', 'wave');
  }
}

// ==========================================
// 6. VRM & VRMA LOADER / CHARACTER INITIALIZATION
// ==========================================
const gltfLoader = new GLTFLoader();
gltfLoader.register((parser) => new VRMLoaderPlugin(parser));

const vrmaLoader = new GLTFLoader();
vrmaLoader.register((parser) => new VRMAnimationLoaderPlugin(parser));

const VRMA_FILES = {
  showBody: { url: './animation/VRMA_01.vrma', loop: false },
  wave: { url: './animation/VRMA_02.vrma', loop: false },
  peace: { url: './animation/VRMA_03.vrma', loop: false },
  shoot: { url: './animation/VRMA_04.vrma', loop: false },
  spin: { url: './animation/VRMA_05.vrma', loop: false },
  pose: { url: './animation/VRMA_06.vrma', loop: false },
  jump: { url: './animation/Jump.vrma', loop: false },
  bow: { url: './animation/bow.vrma', loop: false },
  clapping: { url: './animation/Clapping.vrma', loop: false },
  goodbye: { url: './animation/Goodbye.vrma', loop: false },
  blush: { url: './animation/Blush.vrma', loop: false },
  bashful: { url: './animation/bashful.vrma', loop: false },
  sleepy: { url: './animation/Sleepy.vrma', loop: false },
  think: { url: './animation/thinking.vrma', loop: false },
  angry: { url: './animation/Angry.vrma', loop: false },
  armsCrossed: { url: './animation/Arms_Crossed_Idle-adapted.vrma', loop: true },
  bowAdapted: { url: './animation/Bow-adapted.vrma', loop: false },
  relax: { url: './animation/Relax.vrma', loop: true }
};

const loadedVrmaSet = new Set();
const loadingVrmaPromises = new Map();

async function loadVrmaPreset(name, url, loop = false) {
  const gltf = await vrmaLoader.loadAsync(url);
  const vrmAnim = gltf.userData.vrmAnimations?.[0];
  if (!vrmAnim || !currentVRM || !characterController) return false;

  const clip = createVRMAnimationClip(vrmAnim, currentVRM);

  // Strip baked eye/wink/expression tracks so expressions.js owns the face evenly
  clip.tracks = clip.tracks.filter((track) => {
    const n = track.name.toLowerCase();
    return (
      !n.includes('blink') &&
      !n.includes('wink') &&
      !n.includes('happy') &&
      !n.includes('joy') &&
      !n.includes('relaxed')
    );
  });

  characterController.animations.registerClip(name, clip, { loop });
  console.log(`✅ Loaded VRMA: ${name}`);
  return true;
}

async function ensureVrmaLoaded(name) {
  if (!VRMA_FILES[name] || !currentVRM || !characterController) return false;
  if (loadedVrmaSet.has(name)) return true;

  if (loadingVrmaPromises.has(name)) {
    return loadingVrmaPromises.get(name);
  }

  const { url, loop } = VRMA_FILES[name];
  const promise = (async () => {
    try {
      const ok = await loadVrmaPreset(name, url, loop);
      if (ok) loadedVrmaSet.add(name);
      return ok;
    } catch (err) {
      console.warn(`Could not load VRMA (${name}):`, err);
      return false;
    } finally {
      loadingVrmaPromises.delete(name);
    }
  })();

  loadingVrmaPromises.set(name, promise);
  return promise;
}

async function preloadAllVrmaForProduction() {
  const names = Object.keys(VRMA_FILES);
  for (const name of names) {
    if (!currentVRM || !characterController) break;
    await ensureVrmaLoaded(name);
    await new Promise((r) => setTimeout(r, 150));
  }
  console.log('All VRMA animations ready.');
}

async function playActionSmart(action, opts = { force: true }) {
  if (!characterController || !action || action === 'none') return;
  if (VRMA_FILES[action] && !loadedVrmaSet.has(action)) {
    await ensureVrmaLoaded(action);
  }
  characterController.playAction(action, opts);
}

function disposeCurrentVRM() {
  if (!currentVRM) return;
  loadedVrmaSet.clear();
  loadingVrmaPromises.clear();

  ttsController.stop();
  lipSyncController.setVRM(null);

  scene.remove(currentVRM.scene);
  VRMUtils.deepDispose(currentVRM.scene);
  currentVRM = null;
  characterController = null;

  if (currentObjectURL) {
    URL.revokeObjectURL(currentObjectURL);
    currentObjectURL = null;
  }
}

function focusCameraOnCharacter(vrm) {
  if (!vrm) {
    controls.target.copy(defaultTarget);
    camera.position.copy(defaultCamPos);
    controls.update();
    return;
  }

  const pos = vrm.scene.position;
  const { height, eyeHeight, chestHeight } = characterMetrics;

  const isSitting = characterController?.movement?.isSitting;
  const targetY = isSitting ? chestHeight * 0.65 : chestHeight * 1.04;
  const camY = isSitting ? eyeHeight * 0.68 : eyeHeight * 0.98;

  controls.target.set(pos.x, targetY, pos.z);
  camera.position.set(pos.x, camY, pos.z + height * 1.25);
  controls.update();
}

function frameCharacter(vrm) {
  const box = new THREE.Box3().setFromObject(vrm.scene);
  const size = new THREE.Vector3();
  box.getSize(size);

  vrm.scene.position.y -= box.min.y;
  vrm.scene.position.x = 0;
  vrm.scene.position.z = 0;

  const height = Math.max(size.y, 0.8);
  characterMetrics = {
    height,
    eyeHeight: height * 0.82,
    chestHeight: height * 0.62
  };

  defaultTarget.set(0, characterMetrics.chestHeight * 1.04, 0);
  defaultCamPos.set(0, characterMetrics.eyeHeight * 0.98, height * 1.25);
  focusCameraOnCharacter(vrm);
}

function syncArtistStageLink(url, fileName) {
  const artistLink = document.querySelector('a[href^="./artist.html"]');
  if (!artistLink) return;

  const params = new URLSearchParams();
  if (url && !url.startsWith('blob:')) {
    params.set('vrm', url);
  }
  if (fileName) {
    params.set('name', fileName);
  }
  artistLink.href = params.toString() ? `./artist.html?${params.toString()}` : './artist.html';
}

function loadVRMFromURL(url, fileName = 'Hikari') {
  showLoader(`Loading ${fileName}...`, 10);
  syncArtistStageLink(url, fileName);

  gltfLoader.load(
    url,
    (gltf) => {
      const vrm = gltf.userData.vrm;
      if (!vrm) {
        showError('Invalid VRM file: No VRM data found inside model.');
        return;
      }

      disposeCurrentVRM();

      VRMUtils.removeUnnecessaryVertices(gltf.scene);
      VRMUtils.removeUnnecessaryJoints(gltf.scene);
      VRMUtils.rotateVRM0(vrm);

      currentVRM = vrm;
      scene.add(vrm.scene);
      frameCharacter(vrm);

      characterController = new CharacterController(vrm, camera);
      lipSyncController.setVRM(vrm);

      // On hosted sites / bundled APK, preload all VRMA clips smoothly in background.
      // On mobile localhost preview servers, lazy-load on demand to prevent server crashes.
      if (!IS_LOCAL_DEV_SERVER) {
        preloadAllVrmaForProduction();
      }

      controlDock.classList.remove('hidden');
      btnAutoIdle.classList.remove('hidden');

      hideLoader();
      setStatus(`${personalityManager.profile.name}`, 'ready');

      const greeting = `Welcome back ${personalityManager.profile.userName}! I'm ${personalityManager.profile.name}.`;
      characterController.setEmotion('happy', 0.55, false);
      playActionSmart('wave', { force: true });
      chatUI.showSpeechBubble(greeting, 'happy', 'wave');
      ttsController.speak(greeting, 'happy');
    },
    (progress) => {
      if (progress.total > 0) {
        const pct = Math.min(95, Math.round((progress.loaded / progress.total) * 100));
        updateLoaderProgress(pct);
      }
    },
    (error) => {
      console.error('VRM Load Error:', error);
      showError(`Failed to load VRM: ${error.message || 'Corrupted or unsupported file.'}`);
      setStatus('Load Failed', 'error');
    }
  );
}

// ==========================================
// 7. UI, RESIZE & LIFECYCLE CLEANUP
// ==========================================
fileInput.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  if (!file.name.toLowerCase().endsWith('.vrm')) {
    showError('Please select a valid .vrm file.');
    fileInput.value = '';
    return;
  }

  vrmStorage.saveVRMFile(file).catch(console.warn);

  const objectURL = URL.createObjectURL(file);
  currentObjectURL = objectURL;
  loadVRMFromURL(objectURL, file.name);
  fileInput.value = '';
});

// Auto-load predefined VRM from URL (?vrm=...), cached upload, or default GitHub Pages Hikari model
const presetVrmUrl = startupParams.get('vrm');
const presetName = startupParams.get('name');
const presetSpeaker = startupParams.get('speaker');

if (presetVrmUrl && presetVrmUrl !== 'saved') {
  if (presetName) personalityManager.saveProfile({ name: presetName });
  if (presetSpeaker) ttsController.saveSettings({ vitsSpeaker: presetSpeaker });
  loadVRMFromURL(presetVrmUrl, presetName || 'Hikari');
} else {
  vrmStorage.loadCachedVRM().then((cached) => {
    if (cached) {
      currentObjectURL = cached.url;
      loadVRMFromURL(cached.url, cached.name);
    } else {
      loadVRMFromURL(DEFAULT_HIKARI_URL, 'Hikari');
    }
  }).catch(() => {
    loadVRMFromURL(DEFAULT_HIKARI_URL, 'Hikari');
  });
}

// Apply saved Dark Studio / Cozy Room mode on startup
applyRoomMode(isDarkStudio);

if (btnToggleRoom) {
  btnToggleRoom.addEventListener('click', () => {
    applyRoomMode(!isDarkStudio);
    if (characterController) {
      chatUI.showSpeechBubble(
        isDarkStudio ? 'Dark studio background is on!' : 'Cozy room background is on!',
        'happy',
        'nod'
      );
    }
  });
}

if (btnDayNight) {
  btnDayNight.addEventListener('click', handleToggleDayNight);
}

if (btnResetCam) {
  btnResetCam.addEventListener('click', () => {
    focusCameraOnCharacter(currentVRM);
    if (characterController) {
      chatUI.showSpeechBubble('Camera reset!', 'happy', 'nod');
    }
  });
}

if (btnAutoIdle) {
  btnAutoIdle.addEventListener('click', () => {
    if (!characterController) return;
    const nextState = !characterController.autonomous.enabled;
    characterController.autonomous.setEnabled(nextState);

    const autoIco = btnAutoIdle.querySelector('.rail-ico');
    const autoLabel = btnAutoIdle.querySelector('span:last-child');
    if (autoIco) autoIco.textContent = nextState ? '✨' : '⏸️';
    if (autoLabel) autoLabel.textContent = nextState ? 'Auto' : 'Manual';

    btnAutoIdle.classList.toggle('toggle-active', nextState);
    chatUI.showSpeechBubble(
      nextState ? 'Auto idle is on.' : 'Manual mode is on.',
      'happy',
      'nod'
    );
  });
}

actionPills.forEach((pill) => {
  pill.addEventListener('click', () => {
    const action = pill.dataset.action;
    if (characterController) {
      playActionSmart(action, { force: true });
    }
  });
});

renderer.domElement.addEventListener('pointerdown', (event) => {
  downPos = { x: event.clientX, y: event.clientY, time: performance.now() };
  if (characterController) {
    characterController.onPointerMove(event.clientX, event.clientY);
  }
}, { passive: true });

renderer.domElement.addEventListener('pointermove', (event) => {
  if (characterController) {
    characterController.onPointerMove(event.clientX, event.clientY);
  }
}, { passive: true });

renderer.domElement.addEventListener('pointerup', (event) => {
  const dist = Math.hypot(event.clientX - downPos.x, event.clientY - downPos.y);
  const duration = performance.now() - downPos.time;

  if (dist < 12 && duration < 260) {
    tapPointer.x = (event.clientX / window.innerWidth) * 2 - 1;
    tapPointer.y = -(event.clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(tapPointer, camera);

    if (characterController && currentVRM) {
      const charHits = raycaster.intersectObject(currentVRM.scene, true);
      if (charHits.length > 0) {
        characterController.onCharacterTapped();
        return;
      }
    }

    if (!isDarkStudio && !isOverlayMode) {
      const propHits = raycaster.intersectObjects(roomEnv.clickableObjects, false);
      if (propHits.length > 0) {
        const interactId = propHits[0].object.userData.interactId;
        if (interactId) {
          handleRoomObjectClicked(interactId);
        }
      }
    }
  }
}, { passive: true });

btnCloseError.addEventListener('click', () => {
  hideLoader();
});

window.addEventListener('resize', () => {
  perfManager.onResize();
});

document.addEventListener('visibilitychange', () => {
  isPageVisible = !document.hidden;
  if (isPageVisible) {
    clock.getDelta();
  } else {
    ttsController.stop();
  }
});

window.addEventListener('beforeunload', () => {
  disposeCurrentVRM();
  renderer.dispose();
});

function setStatus(text, state = 'normal') {
  statusText.textContent = text;
  statusDot.className = 'status-dot';
  if (state === 'ready') statusDot.classList.add('ready');
  if (state === 'error') statusDot.classList.add('error');
}

function showLoader(msg, pct = 15) {
  loaderOverlay.classList.remove('hidden');
  loaderSpinner.classList.remove('hidden');
  btnCloseError.classList.add('hidden');
  loaderMessage.textContent = msg;
  progressFill.style.width = `${pct}%`;
}

function updateLoaderProgress(pct) {
  progressFill.style.width = `${pct}%`;
}

function showError(msg) {
  loaderOverlay.classList.remove('hidden');
  loaderSpinner.classList.add('hidden');
  btnCloseError.classList.remove('hidden');
  loaderMessage.textContent = msg;
}

function hideLoader() {
  loaderOverlay.classList.add('hidden');
}

// ==========================================
// 8. MAIN RENDER LOOP
// ==========================================
function animate(nowMs = performance.now()) {
  requestAnimationFrame(animate);

  if (!isPageVisible) return;
  if (!perfManager.shouldRenderFrame(nowMs)) return;

  const delta = Math.min(clock.getDelta(), 0.1);
  perfManager.tick(delta);

  if (!isDarkStudio && !isOverlayMode) {
    lightingController.update(delta);
  }

  if (characterController) {
    lipSyncController.update(delta);
    characterController.update(delta);

    if (contactShadow && currentVRM && !isDarkStudio && !isOverlayMode) {
      contactShadow.position.x = currentVRM.scene.position.x;
      contactShadow.position.z = currentVRM.scene.position.z;
    }
  } else if (currentVRM) {
    currentVRM.update(delta);
  }

  controls.update();
  renderer.render(scene, camera);
}

animate();
