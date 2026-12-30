# NextGen AI — starter website

A black-theme AI chat application starter with:
- Email/password authentication using Supabase Auth
- Persistent conversations and text messages in Supabase PostgreSQL
- AI text responses through OpenAI Chat Completions API
- Image generation endpoint
- Browser speech recognition and speech synthesis for voice interaction
- Code-focused prompting and readable code blocks
- Responsive mobile layout

## Requirements
- Node.js 20+
- Supabase project
- OpenAI API key with access to the selected text and image models

## 1. Supabase setup
1. Create a Supabase project.
2. Open SQL Editor and run the complete contents of `supabase.sql`.
3. In Authentication > Providers, ensure Email is enabled.
4. For easiest testing, keep email confirmation enabled and confirm the signup email before signing in.
5. Copy Project URL, anon/public key, and service_role key from Project Settings > API.

## 2. Configure locally
1. Copy `.env.example` to `.env`.
2. Fill `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `OPENAI_API_KEY`.
3. In `public/app.js`, replace `YOUR_SUPABASE_URL` and `YOUR_SUPABASE_ANON_KEY` with the Supabase Project URL and anon/public key.
4. Set `APP_ORIGIN=http://localhost:10000`.
5. Run:
   ```bash
   npm install
   npm start
   ```
6. Open http://localhost:10000

Never put the service_role key or OpenAI key in frontend files or GitHub.

## 3. GitHub + Render deployment
1. Create a GitHub repository and upload the project files (do not upload `.env`).
2. In Render, create a new **Web Service** connected to that repository.
3. Build command: `npm install`
4. Start command: `npm start`
5. Add these Render Environment variables:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `OPENAI_API_KEY`
   - `OPENAI_CHAT_MODEL` = `gpt-4o-mini` (or another model available to your API account)
   - `OPENAI_IMAGE_MODEL` = `gpt-image-1` (or another image model available to your API account)
   - `APP_ORIGIN` = your deployed Render URL, e.g. `https://your-service.onrender.com`
   - `PORT` = `10000` (Render may provide this automatically)
6. Deploy and open `/api/health`. It should return `ok:true` and `configured:true`.

## Important notes / current starter limitations
- This is a functional MVP starter, not a full ChatGPT clone. API usage may incur provider charges.
- Voice uses browser Web Speech APIs. Recognition availability and voice quality vary by browser/device; use HTTPS (Render provides it) and allow microphone permission. On some browsers speech recognition may not be available.
- Voice recognition currently uses Hindi (India). Browser speech synthesis voices depend on the device.
- The image endpoint returns the generated image to the browser but does not yet archive image files in Supabase Storage.
- PDF upload, web search, image editing, streaming responses, admin dashboard, subscription/billing, and full code sandbox execution are not included yet.
- Do not execute arbitrary generated code on the server. A future code preview should run in an isolated sandbox/iframe.
- Add spending limits and monitor API usage in your AI provider dashboard.

## Media Studio update

The app now includes a **Media Studio** tab:
- **Photo:** load an image, adjust brightness/contrast/saturation, rotate, and export PNG.
- **Audio:** load an audio file, choose start/end points, and export the selected section as WAV.
- **Video:** load a video, choose start/end points, and export a WebM recording when the browser supports `HTMLMediaElement.captureStream` and `MediaRecorder`.

Media Studio runs locally in the browser; these media files are not uploaded to Supabase or the server. Browser codec support varies. Video export is a real-time capture of playback, so keep the tab open and let the selected section play through. This is a lightweight editor, not a full professional timeline editor; advanced background removal, noise reduction, multi-track editing, transitions, and effects are not included.
