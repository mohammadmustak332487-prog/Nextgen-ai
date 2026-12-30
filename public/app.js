// NextGen AI frontend - repaired event wiring and safer initialization
const SUPABASE_URL = 'https://iozhypfngnymknabcbjm.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_7HqOxqOaq4dBVj5RpNnAVw_D_pkr8xn';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

let sb = null;
let session = null;
let signup = false;
let activeChat = null;
let mode = 'chat';
let chats = [];
let photoImage = null;
let photoObjectUrl = null;
let audioBuffer = null;
let audioObjectUrl = null;
let videoObjectUrl = null;
let speechRecognition = null;
let liveVoiceSession = null;
let liveVoiceStream = null;
let liveVoiceModule = null;
let liveVoiceActive = false;
let liveVoiceEventTask = null;
let creatorAccess = false;

function setAuthMsg(message) {
  const el = $('authMsg');
  if (el) el.textContent = message || '';
}

function setMode(nextMode) {
  mode = nextMode;
  ['chat', 'image', 'voice'].forEach(name => {
    const el = $(name + 'Mode');
    if (el) el.classList.toggle('active', name === nextMode);
  });
  const hint = $('modeHint');
  const prompt = $('prompt');
  if (hint) hint.textContent = {
    chat: 'Ask NextGen AI anything',
    image: 'Describe the image you want to create',
    voice: 'Start a continuous live voice conversation'
  }[nextMode] || 'Ask NextGen AI anything';
  if (prompt) {
    prompt.placeholder = nextMode === 'image'
      ? 'Describe an image to generate...'
      : nextMode === 'voice'
        ? 'Speak or type your message...'
        : 'Message NextGen AI...';
  }
}

function authScreen() {
  $('authScreen')?.classList.remove('hidden');
  $('app')?.classList.add('hidden');
}

function appScreen() {
  if (!session?.user) return;
  $('authScreen')?.classList.add('hidden');
  $('app')?.classList.remove('hidden');
  $('userEmail').textContent = session.user.email || '';
  $('studio')?.classList.add('hidden');
  setMode('chat');
  checkCreatorAccess();
  loadChats();
}

async function api(path, options = {}) {
  if (!sb) {
    throw new Error("Supabase is not initialized. Please reload.");
  }

  let { data, error } = await sb.auth.getSession();

  if (error) throw error;

  let currentSession = data.session;

  if (!currentSession) {
    const refreshed = await sb.auth.refreshSession();

    if (refreshed.error || !refreshed.data.session) {
      await sb.auth.signOut();
      session = null;
      authScreen();
      throw new Error("Session expired. Please sign in again.");
    }

    currentSession = refreshed.data.session;
  }

  session = currentSession;

  const makeRequest = async token => {
    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${token}`);

    if (options.body && !(options.body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
    }

    return fetch(`/api${path}`, {
      ...options,
      headers
    });
  };

  let response = await makeRequest(currentSession.access_token);

  // If token expired, refresh and retry once.
  if (response.status === 401) {
    const refreshed = await sb.auth.refreshSession();

    if (refreshed.error || !refreshed.data.session) {
      await sb.auth.signOut();
      session = null;
      authScreen();
      throw new Error("Session expired. Please sign in again.");
    }

    session = refreshed.data.session;
    response = await makeRequest(session.access_token);
  }

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result.error || result.message || "Request failed");
  }

  return result;
}

async function checkCreatorAccess() {
  try { const me = await api('/me'); creatorAccess = me.isCreator === true; $('creatorOpen')?.classList.toggle('hidden', !creatorAccess); }
  catch (error) { creatorAccess = false; $('creatorOpen')?.classList.add('hidden'); console.warn('Creator access check:', error.message); }
}
function creatorDate(value) { if (!value) return '—'; const d = new Date(value); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(); }
async function openCreatorPanel() {
  if (!creatorAccess) return; stopLiveVoice(false); showLiveVoicePanel(false); $('studio')?.classList.add('hidden'); $('welcome')?.classList.add('hidden'); $('messages')?.classList.add('hidden'); $('creatorPanel')?.classList.remove('hidden'); $('sidebar')?.classList.remove('open'); await refreshCreatorPanel();
}
async function refreshCreatorPanel() {
  if (!creatorAccess) return; const msg=$('creatorMessage'); if(msg) msg.textContent='Loading creator data…';
  try { const [o,u]=await Promise.all([api('/creator/overview'),api('/creator/users')]);
    $('creatorUsersCount').textContent=o.stats.users??'—'; $('creatorChatsCount').textContent=o.stats.conversations??'—'; $('creatorMessagesCount').textContent=o.stats.messages??'—'; $('creatorConfirmedCount').textContent=o.stats.confirmedUsers??'—'; $('creatorUserMeta').textContent=`${u.users.length} account(s) shown`;
    $('creatorUserRows').innerHTML=u.users.length?u.users.map(x=>{const self=x.id===session?.user?.id;return `<tr><td>${esc(x.email)}${self?' (you)':''}</td><td>${creatorDate(x.createdAt)}</td><td>${creatorDate(x.lastSignInAt)}</td><td><span class="creator-pill ${x.suspended?'off':''}">${x.suspended?'Suspended':'Active'}</span></td><td>${self?'Creator':`<button type="button" class="creator-refresh" data-user-id="${esc(x.id)}" data-suspended="${x.suspended?'true':'false'}">${x.suspended?'Activate':'Suspend'}</button>`}</td></tr>`;}).join(''):'<tr><td colspan="5">No registered accounts found.</td></tr>';
    if(msg)msg.textContent='Creator data updated.';
  } catch(e){if(msg)msg.textContent='Error: '+e.message;}
}
async function setCreatorUserStatus(id,suspended){const msg=$('creatorMessage');if(msg)msg.textContent='Updating account access…';try{await api(`/creator/users/${encodeURIComponent(id)}/status`,{method:'PATCH',body:JSON.stringify({suspended})});if(msg)msg.textContent=suspended?'Account suspended.':'Account activated.';await refreshCreatorPanel();}catch(e){if(msg)msg.textContent='Could not update account: '+e.message;}}

async function loadChats() {
  try {
    const data = await api('/chats');
    chats = data.chats || [];
    renderChats();
  } catch (error) {
    console.error('Load chats:', error);
  }
}

function renderChats() {
  const list = $('chatList');
  if (!list) return;
  list.innerHTML = chats.map(chat => `
    <div class="chat-item ${chat.id === activeChat ? 'active' : ''}" data-id="${esc(chat.id)}">
      <span>${esc(chat.title)}</span>
      <button type="button" data-delete="${esc(chat.id)}" title="Delete chat" aria-label="Delete chat">×</button>
    </div>
  `).join('');

  list.querySelectorAll('[data-id]').forEach(item => {
    item.addEventListener('click', () => {
      openChat(item.dataset.id).catch(error => alert(error.message));
    });
  });

  list.querySelectorAll('[data-delete]').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      const id = button.dataset.delete;
      if (!confirm('Delete this chat?')) return;
      try {
        await api('/chats/' + encodeURIComponent(id), { method: 'DELETE' });
        if (activeChat === id) {
          activeChat = null;
          $('messages').innerHTML = '';
          $('messages').classList.add('hidden');
          $('welcome').classList.remove('hidden');
        }
        await loadChats();
      } catch (error) {
        alert(error.message);
      }
    });
  });
}

function addMessage(role, content, image) {
  $('welcome')?.classList.add('hidden');
  $('messages')?.classList.remove('hidden');
  const element = document.createElement('div');
  element.className = 'msg ' + (role === 'user' ? 'user' : 'assistant');
  const safeContent = esc(content).replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>').replace(/\n/g, '<br>');
  element.innerHTML = `
    <div class="avatar">${role === 'user' ? 'U' : 'N'}</div>
    <div class="msg-content">${safeContent}${image ? `<img src="${esc(image)}" alt="Generated image">` : ''}</div>
  `;
  $('messages').appendChild(element);
  $('messages').scrollTop = $('messages').scrollHeight;
  return element;
}

async function newChat() {
  const data = await api('/chats', {
    method: 'POST',
    body: JSON.stringify({ title: 'New chat' })
  });
  activeChat = data.chat.id;
  $('messages').innerHTML = '';
  $('messages').classList.add('hidden');
  $('welcome').classList.remove('hidden');
  $('studio').classList.add('hidden');
  renderChats();
  $('sidebar').classList.remove('open');
  return activeChat;
}

async function openChat(id) {
  activeChat = id;
  $('studio').classList.add('hidden');
  $('messages').innerHTML = '';
  $('welcome').classList.add('hidden');
  $('messages').classList.remove('hidden');
  const data = await api('/chats/' + encodeURIComponent(id) + '/messages');
  (data.messages || []).forEach(message => addMessage(message.role, message.content, message.image_url));
  renderChats();
  $('sidebar').classList.remove('open');
}

async function send() {
  const promptEl = $('prompt');
  const sendButton = $('sendBtn');
  const prompt = promptEl.value.trim();
  if (!prompt || sendButton.disabled) return;

  try {
    if (!activeChat) await newChat();
  } catch (error) {
    addMessage('assistant', 'Could not create chat: ' + error.message);
    return;
  }

  promptEl.value = '';
  promptEl.style.height = 'auto';
  addMessage('user', prompt);
  sendButton.disabled = true;

  let waitingMessage = null;
  try {
    if (mode === 'image') {
      waitingMessage = addMessage('assistant', 'Creating your image…');
      const data = await api('/image', {
        method: 'POST',
        body: JSON.stringify({ prompt })
      });
      waitingMessage.remove();
      addMessage('assistant', 'Your generated image:', data.image);
    } else {
      waitingMessage = addMessage('assistant', 'Thinking…');
      const data = await api('/chat', {
        method: 'POST',
        body: JSON.stringify({ conversationId: activeChat, message: prompt })
      });
      waitingMessage.remove();
      addMessage('assistant', data.answer || 'No answer was returned.');
      if (mode === 'voice') speak(data.answer || '');
      const current = chats.find(chat => chat.id === activeChat);
      if (current?.title === 'New chat') {
        await api('/chats/' + encodeURIComponent(activeChat), {
          method: 'PATCH',
          body: JSON.stringify({ title: prompt.slice(0, 45) })
        });
        await loadChats();
      }
    }
  } catch (error) {
    waitingMessage?.remove();
    addMessage('assistant', 'Error: ' + error.message);
  } finally {
    sendButton.disabled = false;
    promptEl.focus();
  }
}

async function loadLiveVoiceSdk() {
  if (!liveVoiceModule) {
    liveVoiceModule = await import('https://esm.sh/@google/genai@3.7.0');
  }
  return liveVoiceModule;
}

function setLiveVoiceStatus(message) {
  const status = $('liveVoiceStatus');
  const oldStatus = $('voiceStatus');
  if (status) status.textContent = message || '';
  if (oldStatus) oldStatus.textContent = message || '';
}

function showLiveVoicePanel(show = true) {
  $('liveVoicePanel')?.classList.toggle('hidden', !show);
}

async function startLiveVoice() {
  if (liveVoiceActive) return;
  const startButton = $('liveVoiceStart');
  if (!navigator.mediaDevices?.getUserMedia) {
    setLiveVoiceStatus('Microphone access requires HTTPS and a supported browser.');
    return;
  }

  try {
    if (startButton) startButton.disabled = true;
    setLiveVoiceStatus('Requesting microphone permission…');

    liveVoiceStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });

    setLiveVoiceStatus('Preparing secure Gemini Live session…');
    const sessionInfo = await api('/live/session', { method: 'POST' });
    const { GoogleGenAI, InteractionWebRTCTransport } = await loadLiveVoiceSdk();

    const clientAi = new GoogleGenAI({
      apiKey: sessionInfo.authToken,
      apiVersion: 'v1beta'
    });
    const transport = new InteractionWebRTCTransport({
      mediaStream: liveVoiceStream,
      audioElement: $('liveVoiceAudio')
    });

    liveVoiceSession = await clientAi.interactions.connect(
      sessionInfo.interactionId,
      { transport, api_version: 'v1beta' },
      { timeout_ms: 30000 }
    );

    liveVoiceActive = true;
    if ($('liveVoiceStart')) $('liveVoiceStart').disabled = true;
    if ($('liveVoiceStop')) $('liveVoiceStop').disabled = false;
    setLiveVoiceStatus('Connected — speak naturally. You can interrupt Gemini anytime.');
    if ($('liveVoiceCaptions')) {
      $('liveVoiceCaptions').textContent = '';
      delete $('liveVoiceCaptions').dataset.currentSource;
    }

    liveVoiceEventTask = (async () => {
      try {
        for await (const event of liveVoiceSession.receive()) {
          if (!liveVoiceActive) break;
          const type = event?.event_type || '';
          if (type === 'output.transcript.delta') {
            const source = event.source || event.transcript?.source || 'model';
            const delta = event.delta || event.text || '';
            const captions = $('liveVoiceCaptions');
            if (captions && delta) {
              const label = source === 'user' ? 'You' : 'NextGen AI';
              if (captions.dataset.currentSource !== source) {
                captions.append(document.createTextNode(`\n${label}: `));
                captions.dataset.currentSource = source;
              }
              captions.append(document.createTextNode(delta));
              captions.scrollTop = captions.scrollHeight;
            }
          } else if (type === 'output.transcript.stop') {
            const captions = $('liveVoiceCaptions');
            if (captions) delete captions.dataset.currentSource;
          } else if (type === 'interaction.requires_reconnection') {
            setLiveVoiceStatus('Connection needs to reconnect. Please end and start again.');
            break;
          } else if (type === 'error') {
            setLiveVoiceStatus(event.message || 'Live voice returned an error.');
          }
        }
      } catch (eventError) {
        if (liveVoiceActive) {
          console.error('Live voice event stream:', eventError);
          setLiveVoiceStatus('Live connection ended: ' + (eventError.message || 'connection error'));
        }
      }
    })();
  } catch (error) {
    console.error('Could not start Live Voice:', error);
    setLiveVoiceStatus('Could not start voice: ' + (error.message || 'Unknown error'));
    await stopLiveVoice(false);
  } finally {
    if (!liveVoiceActive && startButton) startButton.disabled = false;
  }
}

async function stopLiveVoice(updateStatus = true) {
  liveVoiceActive = false;
  try {
    if (liveVoiceSession) {
      const session = liveVoiceSession;
      liveVoiceSession = null;
      try {
        await session.complete();
      } catch (error) {
        console.warn('Live voice close:', error);
        try { session.detach?.(); } catch {}
      }
    }
  } finally {
    if (liveVoiceStream) {
      liveVoiceStream.getTracks().forEach(track => track.stop());
      liveVoiceStream = null;
    }
    if ($('liveVoiceAudio')) $('liveVoiceAudio').srcObject = null;
    if ($('liveVoiceStart')) $('liveVoiceStart').disabled = false;
    if ($('liveVoiceStop')) $('liveVoiceStop').disabled = true;
    if (updateStatus) setLiveVoiceStatus('Conversation ended.');
  }
}

// Kept for the existing click-to-read feature in normal chat.
function speak(text) {
  if (!('speechSynthesis' in window) || !text) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'hi-IN';
  window.speechSynthesis.speak(utterance);
}

function studioStatus(message) {
  $('studioStatus').textContent = message || '';
}

function showEditor(name) {
  document.querySelectorAll('.studio-tab').forEach(button => {
    button.classList.toggle('active', button.dataset.editor === name);
  });
  ['photo', 'audio', 'video'].forEach(editor => {
    $(editor + 'Editor').classList.toggle('hidden', editor !== name);
  });
  studioStatus('');
}

function drawPhoto() {
  if (!photoImage) return;
  const canvas = $('photoCanvas');
  const context = canvas.getContext('2d');
  const degrees = Number($('rotate').value);
  const swap = degrees % 180 !== 0;
  canvas.width = swap ? photoImage.naturalHeight : photoImage.naturalWidth;
  canvas.height = swap ? photoImage.naturalWidth : photoImage.naturalHeight;
  context.save();
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(degrees * Math.PI / 180);
  context.filter = `brightness(${$('brightness').value}%) contrast(${$('contrast').value}%) saturate(${$('saturation').value}%)`;
  context.drawImage(photoImage, -photoImage.naturalWidth / 2, -photoImage.naturalHeight / 2);
  context.restore();
}

function wavBlob(buffer, start, end) {
  const rate = buffer.sampleRate;
  const from = Math.max(0, Math.floor(start * rate));
  const to = Math.min(buffer.length, Math.floor(end * rate));
  const length = to - from;
  const channels = buffer.numberOfChannels;
  const bytes = 44 + length * channels * 2;
  const arrayBuffer = new ArrayBuffer(bytes);
  const view = new DataView(arrayBuffer);
  const writeString = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, bytes - 8, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, length * channels * 2, true);
  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let channel = 0; channel < channels; channel++) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(channel)[from + i]));
      view.setInt16(offset, sample < 0 ? sample * 32768 : sample * 32767, true);
      offset += 2;
    }
  }
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

function bindEvents() {
  $('loginTab').addEventListener('click', () => {
    signup = false;
    $('loginTab').classList.add('active');
    $('signupTab').classList.remove('active');
    $('authBtn').textContent = 'Sign in';
    $('password').autocomplete = 'current-password';
    setAuthMsg('');
  });

  $('signupTab').addEventListener('click', () => {
    signup = true;
    $('signupTab').classList.add('active');
    $('loginTab').classList.remove('active');
    $('authBtn').textContent = 'Create account';
    $('password').autocomplete = 'new-password';
    setAuthMsg('');
  });

  $('authBtn').addEventListener('click', async () => {
    try {
      if (!sb) throw new Error('Supabase did not load. Refresh the page and check your connection.');
      setAuthMsg('Please wait…');
      const email = $('email').value.trim();
      const password = $('password').value;
      if (!email || password.length < 6) {
        throw new Error('Enter a valid email and password of at least 6 characters.');
      }
      const result = signup
        ? await sb.auth.signUp({ email, password })
        : await sb.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      if (signup && !result.data.session) {
        setAuthMsg('Account created. Check your email to confirm, then sign in.');
        return;
      }
      session = result.data.session;
      if (session) appScreen();
      else setAuthMsg('Please check your email and confirm your account.');
    } catch (error) {
      setAuthMsg(error.message);
    }
  });

  $('newChat').addEventListener('click', () => { $('creatorPanel')?.classList.add('hidden'); newChat().catch(error => alert(error.message)); });
  $('creatorOpen')?.addEventListener('click', openCreatorPanel);
  $('creatorRefresh')?.addEventListener('click', refreshCreatorPanel);
  $('creatorClose')?.addEventListener('click', () => { $('creatorPanel')?.classList.add('hidden'); $('welcome')?.classList.toggle('hidden',!!activeChat); $('messages')?.classList.toggle('hidden',!activeChat); });
  $('creatorUserRows')?.addEventListener('click', event => { const b=event.target.closest('[data-user-id]'); if(!b)return; const suspended=b.dataset.suspended!=='true'; if(confirm(`Are you sure you want to ${suspended?'suspend':'activate'} this account?`)) setCreatorUserStatus(b.dataset.userId,suspended); });
  $('sendBtn').addEventListener('click', send);
  $('prompt').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });
  $('prompt').addEventListener('input', () => {
    $('prompt').style.height = 'auto';
    $('prompt').style.height = Math.min($('prompt').scrollHeight, 160) + 'px';
  });

  $('chatMode').addEventListener('click', () => {
    $('creatorPanel')?.classList.add('hidden');
    stopLiveVoice(false);
    showLiveVoicePanel(false);
    setMode('chat');
    $('studio').classList.add('hidden');
    $('welcome').classList.toggle('hidden', !!activeChat);
    $('messages').classList.toggle('hidden', !activeChat);
    document.querySelectorAll('.tool').forEach(button => button.classList.toggle('active', button.id === 'chatMode'));
  });
  $('imageMode').addEventListener('click', () => {
    $('creatorPanel')?.classList.add('hidden');
    stopLiveVoice(false);
    showLiveVoicePanel(false);
    setMode('image');
    $('studio').classList.add('hidden');
    document.querySelectorAll('.tool').forEach(button => button.classList.toggle('active', button.id === 'imageMode'));
  });
  $('voiceMode').addEventListener('click', () => {
    $('creatorPanel')?.classList.add('hidden');
    setMode('voice');
    $('studio').classList.add('hidden');
    $('welcome').classList.add('hidden');
    $('messages').classList.toggle('hidden', !activeChat);
    document.querySelectorAll('.tool').forEach(button => button.classList.toggle('active', button.id === 'voiceMode'));
    showLiveVoicePanel(true);
  });
  $('micBtn').addEventListener('click', () => {
    setMode('voice');
    $('studio').classList.add('hidden');
    showLiveVoicePanel(true);
    startLiveVoice();
  });
  $('liveVoiceStart')?.addEventListener('click', startLiveVoice);
  $('liveVoiceStop')?.addEventListener('click', () => stopLiveVoice(true));
  $('liveVoiceClose')?.addEventListener('click', async () => {
    await stopLiveVoice(false);
    showLiveVoicePanel(false);
  });

  $('logout').addEventListener('click', async () => {
    await stopLiveVoice(false);
    showLiveVoicePanel(false);
    try {
      if (sb) await sb.auth.signOut();
    } finally {
      session = null;
      creatorAccess = false;
      $('creatorOpen')?.classList.add('hidden');
      $('creatorPanel')?.classList.add('hidden');
      activeChat = null;
      chats = [];
      authScreen();
    }
  });

  $('menuBtn').addEventListener('click', () => $('sidebar').classList.toggle('open'));
  $('themeBtn').addEventListener('click', () => document.body.classList.toggle('light'));

  document.querySelectorAll('[data-prompt]').forEach(button => {
    button.addEventListener('click', () => {
      $('studio').classList.add('hidden');
      $('prompt').value = button.dataset.prompt;
      $('prompt').focus();
    });
  });

  document.querySelectorAll('[data-mode]').forEach(button => {
    button.addEventListener('click', () => {
      const selectedMode = button.dataset.mode;
      setMode(selectedMode);
      $('studio').classList.add('hidden');
      if (selectedMode === 'voice') {
        showLiveVoicePanel(true);
      } else {
        showLiveVoicePanel(false);
        $('prompt').focus();
      }
      document.querySelectorAll('.tool').forEach(tool => {
        tool.classList.toggle('active', tool.id === selectedMode + 'Mode');
      });
    });
  });

  $('messages').addEventListener('click', event => {
    const message = event.target.closest('.msg.assistant');
    if (message && event.target.tagName !== 'IMG') {
      const text = message.querySelector('.msg-content')?.innerText || '';
      if (text && !text.startsWith('Thinking')) speak(text);
    }
  });

  $('studioMode').addEventListener('click', () => {
    stopLiveVoice(false);
    showLiveVoicePanel(false);
    mode = 'studio';
    document.querySelectorAll('.tool').forEach(button => button.classList.toggle('active', button.id === 'studioMode'));
    $('welcome').classList.add('hidden');
    $('messages').classList.add('hidden');
    $('studio').classList.remove('hidden');
    $('modeHint').textContent = 'Edit media locally in your browser';
    $('sidebar').classList.remove('open');
  });

  document.querySelectorAll('.studio-tab').forEach(button => {
    button.addEventListener('click', () => showEditor(button.dataset.editor));
  });

  $('photoFile').addEventListener('change', event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (photoObjectUrl) URL.revokeObjectURL(photoObjectUrl);
    photoObjectUrl = URL.createObjectURL(file);
    photoImage = new Image();
    photoImage.onload = drawPhoto;
    photoImage.onerror = () => studioStatus('Could not open this photo.');
    photoImage.src = photoObjectUrl;
    studioStatus('Photo loaded. Adjust the controls, then download.');
  });

  ['brightness', 'contrast', 'saturation', 'rotate'].forEach(id => {
    $(id).addEventListener('input', drawPhoto);
    $(id).addEventListener('change', drawPhoto);
  });

  $('photoDownload').addEventListener('click', () => {
    if (!$('photoCanvas').width) {
      studioStatus('Choose a photo first.');
      return;
    }
    const link = document.createElement('a');
    link.download = 'nextgen-edited-photo.png';
    link.href = $('photoCanvas').toDataURL('image/png');
    link.click();
    studioStatus('Edited photo exported as PNG.');
  });

  $('audioFile').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (audioObjectUrl) URL.revokeObjectURL(audioObjectUrl);
      audioObjectUrl = URL.createObjectURL(file);
      $('audioPreview').src = audioObjectUrl;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error('Web Audio is not supported in this browser.');
      const audioContext = new AudioContextClass();
      audioBuffer = await audioContext.decodeAudioData(await file.arrayBuffer());
      $('audioStart').value = 0;
      $('audioEnd').value = audioBuffer.duration.toFixed(2);
      $('audioStart').max = audioBuffer.duration;
      $('audioEnd').max = audioBuffer.duration;
      await audioContext.close();
      studioStatus(`Audio loaded (${audioBuffer.duration.toFixed(2)} seconds).`);
    } catch (error) {
      audioBuffer = null;
      studioStatus('Could not read this audio: ' + error.message);
    }
  });

  $('audioDownload').addEventListener('click', () => {
    if (!audioBuffer) {
      studioStatus('Choose an audio file first.');
      return;
    }
    const start = Number($('audioStart').value);
    const end = Number($('audioEnd').value);
    if (!(end > start && start >= 0 && end <= audioBuffer.duration)) {
      studioStatus('Enter a valid start and end time.');
      return;
    }
    const url = URL.createObjectURL(wavBlob(audioBuffer, start, end));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'nextgen-trimmed-audio.wav';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    studioStatus('Trimmed WAV exported.');
  });

  $('videoFile').addEventListener('change', event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (videoObjectUrl) URL.revokeObjectURL(videoObjectUrl);
    videoObjectUrl = URL.createObjectURL(file);
    $('videoPreview').src = videoObjectUrl;
    $('videoPreview').onloadedmetadata = () => {
      const duration = $('videoPreview').duration;
      $('videoStart').value = 0;
      $('videoEnd').value = duration.toFixed(2);
      $('videoStart').max = duration;
      $('videoEnd').max = duration;
      studioStatus(`Video loaded (${duration.toFixed(2)} seconds).`);
    };
  });

  $('videoDownload').addEventListener('click', async () => {
    const video = $('videoPreview');
    const start = Number($('videoStart').value);
    const end = Number($('videoEnd').value);
    if (!video.src || !Number.isFinite(video.duration)) {
      studioStatus('Choose a video first.');
      return;
    }
    if (!(end > start && start >= 0 && end <= video.duration)) {
      studioStatus('Enter a valid start and end time.');
      return;
    }
    const capture = video.captureStream || video.mozCaptureStream;
    if (!capture || !window.MediaRecorder) {
      studioStatus('This browser does not support video export. Try a recent desktop Chrome browser.');
      return;
    }
    try {
      video.pause();
      video.currentTime = start;
      await new Promise((resolve, reject) => {
        video.onseeked = resolve;
        video.onerror = reject;
      });
      const stream = capture.call(video);
      const mime = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm'
      ].find(type => MediaRecorder.isTypeSupported(type));
      if (!mime) throw new Error('No supported WebM recording format found.');

      const recorder = new MediaRecorder(stream, { mimeType: mime });
      const chunks = [];
      recorder.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => studioStatus('Video export failed.');
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: mime });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'nextgen-trimmed-video.webm';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        stream.getTracks().forEach(track => track.stop());
        studioStatus('Trimmed video exported as WebM.');
      };
      recorder.start(250);
      studioStatus('Exporting video… please keep this tab open.');
      await video.play();
      const timer = setInterval(() => {
        if (video.currentTime >= end || video.ended) {
          clearInterval(timer);
          video.pause();
          if (recorder.state !== 'inactive') recorder.stop();
        }
      }, 50);
    } catch (error) {
      studioStatus('Video export error: ' + error.message);
    }
  });
}

async function initialize() {
  bindEvents();
  authScreen();

  try {
    if (!window.supabase?.createClient) {
      throw new Error('Supabase library did not load. Check internet/CDN access.');
    }
    if (!SUPABASE_URL.startsWith('https://') || !SUPABASE_ANON_KEY) {
      throw new Error('Supabase URL or publishable/anon key is missing.');
    }

    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const { data, error } = await sb.auth.getSession();
    if (error) throw error;

    if (data.session) {
      session = data.session;
      appScreen();
    }

    sb.auth.onAuthStateChange((_event, nextSession) => {
      if (nextSession) {
        session = nextSession;
        appScreen();
      } else if (session) {
        session = null;
        activeChat = null;
        authScreen();
      }
    });
  } catch (error) {
    console.error('NextGen initialization error:', error);
    setAuthMsg('Setup error: ' + error.message);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
  initialize();
}
