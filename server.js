import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.APP_ORIGIN ? process.env.APP_ORIGIN.split(',').map(x=>x.trim()) : true }));
app.use(express.json({ limit: '12mb' }));
app.use(express.static('public'));
app.use('/api/', rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: true, legacyHeaders: false }));

const required = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'GEMINI_API_KEY'
];
const missing = required.filter(k => !process.env[k]);
const admin = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession:false } })
  : null;

function userClient(token) {
  if (!process.env.SUPABASE_URL ||
      !process.env.SUPABASE_ANON_KEY) {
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
async function auth(req,res,next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i,'');
    if (!token) return res.status(401).json({ error:'Please sign in first.' });
    const sb = userClient(token);
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data?.user) return res.status(401).json({ error:'Session expired. Please sign in again.' });
    req.user = data.user; req.sb = sb; next();
  } catch { res.status(401).json({ error:'Authentication failed.' }); }
}
function ensureConfig(res) {
  if (missing.length) { res.status(503).json({ error:`Server setup incomplete: ${missing.join(', ')}` }); return false; }
  return true;
}
app.get('/api/health', (_req,res)=>res.json({ok:true,app:'NextGen AI',configured:missing.length===0,missing}));
app.get('/api/me', auth, (req,res)=>res.json({id:req.user.id,email:req.user.email}));

app.get('/api/chats', auth, async (req,res)=>{
  const {data,error}=await req.sb.from('conversations').select('id,title,created_at,updated_at').eq('user_id',req.user.id).order('updated_at',{ascending:false}).limit(100);
  if(error) return res.status(400).json({error:error.message}); res.json({chats:data});
});
app.post('/api/chats', auth, async (req,res)=>{
  const title=String(req.body.title||'New chat').slice(0,80);
  const {data,error}=await req.sb.from('conversations').insert({user_id:req.user.id,title}).select().single();
  if(error) return res.status(400).json({error:error.message}); res.json({chat:data});
});
app.get('/api/chats/:id/messages', auth, async (req,res)=>{
  const {data,error}=await req.sb.from('messages').select('id,role,content,image_url,created_at').eq('conversation_id',req.params.id).eq('user_id',req.user.id).order('created_at');
  if(error) return res.status(400).json({error:error.message}); res.json({messages:data});
});
app.delete('/api/chats/:id', auth, async (req,res)=>{
  const {error}=await req.sb.from('conversations').delete().eq('id',req.params.id).eq('user_id',req.user.id);
  if(error) return res.status(400).json({error:error.message}); res.json({ok:true});
});
app.patch('/api/chats/:id', auth, async (req,res)=>{
  const title=String(req.body.title||'New chat').slice(0,80);
  const {error}=await req.sb.from('conversations').update({title,updated_at:new Date().toISOString()}).eq('id',req.params.id).eq('user_id',req.user.id);
  if(error) return res.status(400).json({error:error.message}); res.json({ok:true});
});

app.post('/api/chat', auth, async (req,res)=>{
  if(!ensureConfig(res)) return;
  const {conversationId,message}=req.body;
  const prompt=String(message||'').trim();
  if(!conversationId || !prompt || prompt.length>20000) return res.status(400).json({error:'A valid chat and message (under 20,000 characters) are required.'});
  const {data:chat,error:chatErr}=await req.sb.from('conversations').select('id').eq('id',conversationId).eq('user_id',req.user.id).single();
  if(chatErr || !chat) return res.status(404).json({error:'Chat not found.'});
  const {error:saveErr}=await req.sb.from('messages').insert({conversation_id:conversationId,user_id:req.user.id,role:'user',content:prompt});
  if(saveErr) return res.status(400).json({error:saveErr.message});
  const {data:history}=await req.sb.from('messages').select('role,content').eq('conversation_id',conversationId).eq('user_id',req.user.id).order('created_at',{ascending:true}).limit(30);
  try {
    const response=await fetch('https://api.openai.com/v1/chat/completions',{
      method:'POST',headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,'Content-Type':'application/json'},
      body:JSON.stringify({model:process.env.OPENAI_CHAT_MODEL||'gpt-4o-mini',messages:[{role:'system',content:'You are NextGen AI, a helpful, accurate assistant. Respond in the language used by the user. For code, provide clear explanations and fenced code blocks.'},...(history||[])]})
    });
    const result=await response.json();
    if(!response.ok) throw new Error(result.error?.message||`AI provider error ${response.status}`);
    const answer=result.choices?.[0]?.message?.content||'I could not generate a response.';
    const {error}=await req.sb.from('messages').insert({conversation_id:conversationId,user_id:req.user.id,role:'assistant',content:answer});
    if(error) throw error;
    await req.sb.from('conversations').update({updated_at:new Date().toISOString()}).eq('id',conversationId);
    res.json({answer});
  } catch(e) { res.status(502).json({error:e.message||'AI request failed.'}); }
});

app.post('/api/image', auth, async (req,res)=>{
  if(!ensureConfig(res)) return;
  const prompt=String(req.body.prompt||'').trim();
  if(!prompt || prompt.length>4000) return res.status(400).json({error:'Enter an image prompt (under 4,000 characters).'});
  try {
    const r=await fetch('https://api.openai.com/v1/images/generations',{method:'POST',headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({model:process.env.OPENAI_IMAGE_MODEL||'gpt-image-1',prompt,size:'1024x1024'})});
    const data=await r.json();
    if(!r.ok) throw new Error(data.error?.message||`Image API error ${r.status}`);
    res.json({image:data.data?.[0]?.url|| (data.data?.[0]?.b64_json ? `data:image/png;base64,${data.data[0].b64_json}` : null)});
  } catch(e) { res.status(502).json({error:e.message||'Image generation failed.'}); }
});

app.get('*',(_req,res)=>res.sendFile(process.cwd()+'/public/index.html'));
const port=process.env.PORT||10000;
app.listen(port,()=>console.log(`NextGen AI running on ${port}`));
