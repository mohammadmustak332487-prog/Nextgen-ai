import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import { GoogleGenAI } from '@google/genai';

const app = express();

app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(cors({
  origin: process.env.APP_ORIGIN
    ? process.env.APP_ORIGIN.split(',').map(x => x.trim())
    : true
}));

app.use(express.json({ limit: '12mb' }));
app.use(express.static('public'));

app.use('/api/', rateLimit({
  windowMs: 60_000,
  limit: 40,
  standardHeaders: true,
  legacyHeaders: false
}));

// ===============================
// CONFIGURATION
// ===============================

const required = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'GEMINI_API_KEY'
];

const missing = required.filter(
  key => !process.env[key]?.trim()
);

const admin =
  process.env.SUPABASE_URL &&
  process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(
        process.env.SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY,
        { auth: { persistSession: false } }
      )
    : null;

// ===============================
// SUPABASE CLIENT
// ===============================

function userClient(token) {
  if (
    !process.env.SUPABASE_URL ||
    !process.env.SUPABASE_ANON_KEY
  ) {
    throw new Error('Supabase configuration missing.');
  }

  return createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_ANON_KEY,
    {
      global: {
        headers: {
          Authorization: `Bearer ${token}`
        }
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
      }
    }
  );
}

// ===============================
// AUTHENTICATION
// ===============================

async function auth(req, res, next) {
  try {
    const authorization = req.headers.authorization || '';

    // Correctly extract the Bearer token.
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    const token = match ? match[1].trim() : '';

    if (!token) {
      return res.status(401).json({
        error: 'Please sign in first.'
      });
    }

    const sb = userClient(token);
    const { data, error } = await sb.auth.getUser(token);

    if (error || !data?.user) {
      console.error(
        'Supabase token verification failed:',
        error?.message || 'No user returned'
      );

      return res.status(401).json({
        error: 'Session expired. Please sign in again.'
      });
    }

    req.user = data.user;
    req.sb = sb;

    return next();

  } catch (error) {
    console.error('Authentication error:', error);

    return res.status(401).json({
      error: 'Authentication failed.'
    });
  }
}

// ===============================
// CREATOR-ONLY ACCESS
// ===============================
function isCreator(req) {
  const configuredEmail = String(process.env.CREATOR_EMAIL || '').trim().toLowerCase();
  const signedInEmail = String(req.user?.email || '').trim().toLowerCase();
  return Boolean(configuredEmail && signedInEmail && configuredEmail === signedInEmail);
}

function requireCreator(req, res, next) {
  if (!admin) return res.status(503).json({ error: 'Supabase admin service is not configured on the server.' });
  if (!process.env.CREATOR_EMAIL?.trim()) {
    return res.status(503).json({ error: 'Creator panel is not configured. Set CREATOR_EMAIL in Render.' });
  }
  if (!isCreator(req)) {
    return res.status(403).json({ error: 'Creator access only.' });
  }
  return next();
}

// ===============================
// CONFIG CHECK
// ===============================

function ensureConfig(res) {
  if (missing.length) {
    res.status(503).json({
      error: `Server setup incomplete: ${missing.join(', ')}`
    });

    return false;
  }

  return true;
}

// ===============================
// GEMINI API HELPER WITH RETRY + FALLBACK
// ===============================

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function geminiRequest(model, body, fallbackModels = []) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is missing.');
  }

  const models = [...new Set(
    [model, ...fallbackModels]
      .map(value => String(value || '').trim())
      .filter(Boolean)
  )];

  const retryableStatuses = [429, 500, 502, 503, 504];
  let lastError;

  for (const currentModel of models) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        console.log(
          `Gemini request: ${currentModel}, attempt ${attempt}/3`
        );

        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(currentModel)}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': process.env.GEMINI_API_KEY
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(90000)
          }
        );

        const raw = await response.text();

        let data;
        try {
          data = JSON.parse(raw);
        } catch {
          data = {};
        }

        if (response.ok) {
          console.log(`Gemini success: ${currentModel}`);
          return data;
        }

        const errorMessage =
          data.error?.message ||
          `Gemini API error ${response.status}`;

        lastError = new Error(
          `${currentModel}: ${errorMessage}`
        );

        if (!retryableStatuses.includes(response.status)) {
          break;
        }

        console.warn(
          `Gemini temporary error ${response.status}: ${currentModel}`
        );

      } catch (error) {
        lastError = error;

        console.warn(
          `Gemini request failed: ${currentModel}: ${error.message}`
        );
      }

      if (attempt < 3) {
        const delay = Math.min(1000 * (2 ** (attempt - 1)), 8000);
        await sleep(delay);
      }
    }

    console.warn(`Trying next Gemini model after: ${currentModel}`);
  }

  throw new Error(
    `All Gemini models failed. ${lastError?.message || 'Unknown error'}`
  );
}


// ===============================
// GEMINI LIVE VOICE SESSION TOKEN
// ===============================
// The long-lived Gemini API key stays on the server.
// Only an interaction-scoped temporary token is returned to the browser.
app.post('/api/live/session', auth, async (_req, res) => {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
  }

  try {
    const liveModel = process.env.GEMINI_LIVE_MODEL || 'gemini-live-1';
    const liveVoice = process.env.GEMINI_LIVE_VOICE || 'Fola';
    const liveLanguage = process.env.GEMINI_LIVE_LANGUAGE || 'hi-IN';

    const serverAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta'
    });

    const interaction = await serverAi.interactions.create({
      model: liveModel,
      store: false,
      system_instruction:
        'You are NextGen AI, a helpful and accurate voice assistant. ' +
        'Speak naturally and keep spoken answers clear and reasonably concise. ' +
        'Reply in the same language the user speaks, including Hindi, English or Hinglish. ' +
        'Let the user interrupt you and respond to the latest thing they say.',
      generation_config: {
        thinking_level: 'low',
        speech_config: [{ voice: liveVoice, language: liveLanguage }]
      },
      api_version: 'v1beta'
    });

    if (!interaction?.id) throw new Error('Gemini did not return a live interaction ID.');

    const tokenResult = await serverAi.interactions.authTokens.create(
      interaction.id,
      { api_version: 'v1beta' }
    );

    if (!tokenResult?.auth_token) throw new Error('Gemini did not return a temporary voice token.');

    res.json({
      interactionId: interaction.id,
      authToken: tokenResult.auth_token,
      expiresAt: tokenResult.expires_at || null,
      model: liveModel
    });
  } catch (error) {
    console.error('Gemini Live session error:', error);
    res.status(502).json({ error: error.message || 'Could not start Gemini Live Voice.' });
  }
});

// ===============================
// HEALTH CHECK
// ===============================

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    app: 'NextGen AI',
    provider: 'Google Gemini',
    configured: missing.length === 0,
    missing
  });
});

// ===============================
// CURRENT USER
// ===============================

app.get('/api/me', auth, (req, res) => {
  res.json({
    id: req.user.id,
    email: req.user.email,
    isCreator: isCreator(req)
  });
});

// ===============================
// CREATOR CONTROL PANEL API
// ===============================
app.get('/api/creator/overview', auth, requireCreator, async (_req, res) => {
  try {
    const [usersResult, chatsResult, messagesResult] = await Promise.all([
      admin.auth.admin.listUsers({ page: 1, perPage: 200 }),
      admin.from('conversations').select('id', { count: 'exact', head: true }),
      admin.from('messages').select('id', { count: 'exact', head: true })
    ]);

    if (usersResult.error) throw usersResult.error;
    if (chatsResult.error) throw chatsResult.error;
    if (messagesResult.error) throw messagesResult.error;

    const users = usersResult.data?.users || [];
    res.json({
      stats: {
        users: usersResult.data?.total ?? users.length,
        conversations: chatsResult.count ?? 0,
        messages: messagesResult.count ?? 0,
        confirmedUsers: users.filter(user => user.email_confirmed_at).length
      },
      creatorEmail: process.env.CREATOR_EMAIL
    });
  } catch (error) {
    console.error('Creator overview error:', error);
    res.status(400).json({ error: error.message || 'Could not load creator overview.' });
  }
});

app.get('/api/creator/users', auth, requireCreator, async (_req, res) => {
  try {
    const result = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
    if (result.error) throw result.error;
    const users = (result.data?.users || []).map(user => ({
      id: user.id,
      email: user.email || '',
      createdAt: user.created_at || null,
      lastSignInAt: user.last_sign_in_at || null,
      confirmed: Boolean(user.email_confirmed_at),
      suspended: Boolean(user.banned_until && new Date(user.banned_until).getTime() > Date.now())
    }));
    res.json({ users, total: result.data?.total ?? users.length, limit: 200 });
  } catch (error) {
    console.error('Creator users error:', error);
    res.status(400).json({ error: error.message || 'Could not load users.' });
  }
});

app.patch('/api/creator/users/:id/status', auth, requireCreator, async (req, res) => {
  try {
    const userId = String(req.params.id || '').trim();
    if (!userId || userId === req.user.id) {
      return res.status(400).json({ error: 'Invalid user selection.' });
    }
    const suspended = req.body?.suspended === true;
    const result = await admin.auth.admin.updateUserById(userId, {
      ban_duration: suspended ? '876000h' : 'none'
    });
    if (result.error) throw result.error;
    res.json({ ok: true, suspended });
  } catch (error) {
    console.error('Creator status update error:', error);
    res.status(400).json({ error: error.message || 'Could not update user status.' });
  }
});

// ===============================
// GET ALL CHATS
// ===============================

app.get('/api/chats', auth, async (req, res) => {
  try {
    const { data, error } = await req.sb
      .from('conversations')
      .select('id,title,created_at,updated_at')
      .eq('user_id', req.user.id)
      .order('updated_at', { ascending: false })
      .limit(100);

    if (error) throw error;

    res.json({ chats: data || [] });

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ===============================
// CREATE CHAT
// ===============================

app.post('/api/chats', auth, async (req, res) => {
  try {
    const title = String(
      req.body.title || 'New chat'
    ).slice(0, 80);

    const { data, error } = await req.sb
      .from('conversations')
      .insert({
        user_id: req.user.id,
        title
      })
      .select()
      .single();

    if (error) throw error;

    res.json({ chat: data });

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ===============================
// GET CHAT MESSAGES
// ===============================

app.get('/api/chats/:id/messages', auth, async (req, res) => {
  try {
    const { data, error } = await req.sb
      .from('messages')
      .select('id,role,content,image_url,created_at')
      .eq('conversation_id', req.params.id)
      .eq('user_id', req.user.id)
      .order('created_at');

    if (error) throw error;

    res.json({ messages: data || [] });

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ===============================
// DELETE CHAT
// ===============================

app.delete('/api/chats/:id', auth, async (req, res) => {
  try {
    const { error } = await req.sb
      .from('conversations')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user.id);

    if (error) throw error;

    res.json({ ok: true });

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ===============================
// UPDATE CHAT TITLE
// ===============================

app.patch('/api/chats/:id', auth, async (req, res) => {
  try {
    const title = String(
      req.body.title || 'New chat'
    ).slice(0, 80);

    const { error } = await req.sb
      .from('conversations')
      .update({
        title,
        updated_at: new Date().toISOString()
      })
      .eq('id', req.params.id)
      .eq('user_id', req.user.id);

    if (error) throw error;

    res.json({ ok: true });

  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ===============================
// GEMINI CHAT
// ===============================

app.post('/api/chat', auth, async (req, res) => {
  if (!ensureConfig(res)) return;

  const { conversationId, message } = req.body;
  const prompt = String(message || '').trim();

  if (
    !conversationId ||
    !prompt ||
    prompt.length > 20000
  ) {
    return res.status(400).json({
      error: 'A valid chat and message are required.'
    });
  }

  try {
    const { data: chat, error: chatErr } = await req.sb
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .eq('user_id', req.user.id)
      .single();

    if (chatErr || !chat) {
      return res.status(404).json({
        error: 'Chat not found.'
      });
    }

    const { error: saveErr } = await req.sb
      .from('messages')
      .insert({
        conversation_id: conversationId,
        user_id: req.user.id,
        role: 'user',
        content: prompt
      });

    if (saveErr) throw saveErr;

    const { data: history, error: historyErr } = await req.sb
      .from('messages')
      .select('role,content')
      .eq('conversation_id', conversationId)
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: true })
      .limit(30);

    if (historyErr) throw historyErr;

    const contents = (history || []).map(item => ({
      role: item.role === 'assistant' ? 'model' : 'user',
      parts: [{
        text: item.content
      }]
    }));

    const model =
      process.env.GEMINI_CHAT_MODEL ||
      'gemini-3.5-flash-lite';

    const fallbackModels = (
      process.env.GEMINI_CHAT_FALLBACK_MODELS ||
      'gemini-3.5-flash-lite'
    )
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);

    const result = await geminiRequest(
      model,
      {
        systemInstruction: {
          parts: [{
            text:
              'You are NextGen AI, a helpful and accurate AI assistant. ' +
              'Reply in the same language as the user. ' +
              'Help with education, coding, explanations and general questions. ' +
              'Provide clear code examples when requested.'
          }]
        },

        contents,

        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 4096
        }
      },
      fallbackModels
    );

    const answer = (
      result.candidates?.[0]?.content?.parts || []
    )
      .filter(part => part.text)
      .map(part => part.text)
      .join('\n')
      .trim();

    if (!answer) {
      throw new Error(
        result.promptFeedback?.blockReason
          ? 'Request blocked by Gemini safety settings.'
          : 'Gemini returned an empty response.'
      );
    }

    const { error: messageError } = await req.sb
      .from('messages')
      .insert({
        conversation_id: conversationId,
        user_id: req.user.id,
        role: 'assistant',
        content: answer
      });

    if (messageError) throw messageError;

    await req.sb
      .from('conversations')
      .update({
        updated_at: new Date().toISOString()
      })
      .eq('id', conversationId)
      .eq('user_id', req.user.id);

    res.json({ answer });

  } catch (error) {
    console.error('Gemini chat error:', error);

    res.status(502).json({
      error: error.message || 'Gemini request failed.'
    });
  }
});

// ===============================
// GEMINI IMAGE GENERATION
// ===============================

app.post('/api/image', auth, async (req, res) => {
  if (!ensureConfig(res)) return;

  const prompt = String(
    req.body.prompt || ''
  ).trim();

  if (!prompt || prompt.length > 4000) {
    return res.status(400).json({
      error: 'Enter a valid image prompt.'
    });
  }

  try {
    const model =
      process.env.GEMINI_IMAGE_MODEL ||
      'gemini-2.5-flash-image';

    const result = await geminiRequest(model, {
      contents: [{
        role: 'user',
        parts: [{
          text: prompt
        }]
      }],

      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE']
      }
    });

    const parts =
      result.candidates?.[0]?.content?.parts || [];

    const imagePart = parts.find(
      part => part.inlineData?.data
    );

    if (!imagePart) {
      throw new Error(
        'Gemini did not return an image. Check model access and API limits.'
      );
    }

    const mime =
      imagePart.inlineData.mimeType || 'image/png';

    res.json({
      image:
        `data:${mime};base64,${imagePart.inlineData.data}`
    });

  } catch (error) {
    console.error('Gemini image error:', error);

    res.status(502).json({
      error: error.message || 'Image generation failed.'
    });
  }
});

// ===============================
// FRONTEND FALLBACK
// ===============================

app.get(/.*/, (_req, res) => {
  res.sendFile(
    process.cwd() + '/public/index.html'
  );
});

// ===============================
// START SERVER
// ===============================

const port = process.env.PORT || 10000;

console.log(
  `Gemini chat model configured: ${process.env.GEMINI_CHAT_MODEL || 'gemini-3.5-flash-lite'}`
);

app.listen(port, () => {
  console.log(`NextGen AI running on port ${port}`);
});
