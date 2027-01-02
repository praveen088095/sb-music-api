import { OpenAPIHono } from '@hono/zod-openapi'
import { apiReference } from '@scalar/hono-api-reference'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { prettyJSON } from 'hono/pretty-json'
import { Home } from './pages/home'
import type { Routes } from '#common/types'
import type { HTTPException } from 'hono/http-exception'

export class App {
  private app: OpenAPIHono

  constructor(routes: Routes[]) {
    this.app = new OpenAPIHono()

    this.initializeGlobalMiddlewares()
    this.initializeRoutes(routes)
    this.initializeSwaggerUI()
    this.initializeRouteFallback()
    this.initializeErrorHandler()
  }

  private initializeRoutes(routes: Routes[]) {
    routes.forEach((route) => {
      route.initRoutes()
      this.app.route('/api', route.controller)
    })

    this.app.route('/', Home)
  }

  private initializeGlobalMiddlewares() {
    this.app.use(logger())
    this.app.use(prettyJSON())
    this.app.use(cors())
  }

  private initializeSwaggerUI() {
    this.app.doc31('/swagger', (c) => {
      const { protocol: urlProtocol, hostname, port } = new URL(c.req.url)
      const protocol = c.req.header('x-forwarded-proto') ? `${c.req.header('x-forwarded-proto')}:` : urlProtocol

      return {
        openapi: '3.1.0',

        info: {
          version: '1.0.0',
          title: 'JioSaavn API',
          description: `# Introduction 
        \nJioSaavn API, accessible at [saavn.dev](https://saavn.dev), is an unofficial API that allows users to download high-quality songs from [JioSaavn](https://jiosaavn.com). 
        It offers a fast, reliable, and easy-to-use API for developers. \n`
        },
        servers: [{ url: `${protocol}//${hostname}${port ? `:${port}` : ''}`, description: 'Current environment' }]
      }
    })

    this.app.get(
      '/docs',
      apiReference({
        pageTitle: 'JioSaavn API Documentation',
        theme: 'deepSpace',
        isEditable: false,
        layout: 'modern',
        darkMode: true,
        metaData: {
          applicationName: 'JioSaavn API',
          author: 'Sumit Kolhe',
          creator: 'Sumit Kolhe',
          publisher: 'Sumit Kolhe',
          robots: 'index, follow',
          description:
            'JioSaavn API is an unofficial wrapper written in TypeScript for jiosaavn.com providing programmatic access to a vast library of songs, albums, artists, playlists, and more.'
        },
        url: '/swagger'
      })
    )
  }

  private initializeRouteFallback() {
    this.app.get('/api/transcribe-live', async (c) => {
  if ((c.req.header('Upgrade') || '').toLowerCase() !== 'websocket') {
    return c.text('Expected WebSocket upgrade', 426);
  }
  const apiKey = (c.env as any)?.GEMINI_API_KEY;
  if (!apiKey) {
    return c.text('GEMINI_API_KEY not set', 500);
  }

  const upstreamUrl = `https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
  const upstreamRes = await fetch(upstreamUrl, {
    headers: { Upgrade: 'websocket' }
  });
  const upstream = (upstreamRes as any).webSocket;
  if (!upstream) {
    const errText = await upstreamRes.text().catch(() => 'Upstream WS handshake failed');
    return c.text(errText, 502);
  }
  upstream.accept();

  const pair = new (globalThis as any).WebSocketPair();
  const [client, server] = Object.values(pair) as any[];
  server.accept();

  server.addEventListener('message', (ev: any) => {
    try { upstream.send(ev.data); } catch {}
  });
  upstream.addEventListener('message', (ev: any) => {
    try { server.send(ev.data); } catch {}
  });
  server.addEventListener('close', (ev: any) => {
    try { upstream.close(ev.code || 1000, ev.reason || ''); } catch {}
  });
  upstream.addEventListener('close', (ev: any) => {
    try { server.close(ev.code || 1000, ev.reason || ''); } catch {}
  });
  server.addEventListener('error', () => {
    try { upstream.close(1011, 'client error'); } catch {}
  });
  upstream.addEventListener('error', () => {
    try { server.close(1011, 'upstream error'); } catch {}
  });

  return new Response(null, { status: 101, webSocket: client } as any);
});

    this.app.post('/api/ocr', async (c) => {
      try {
        const body = await c.req.json();
        const imageBase64 = (body?.imageBase64 || '').toString().trim();
        const mimeType = (body?.mimeType || 'image/jpeg').toString();
        if (!imageBase64) return c.json({ error: 'Missing imageBase64' }, 400);

        const apiKey = (c.env as any).GEMINI_API_KEY;
        if (!apiKey) return c.json({ error: 'Missing Gemini API key' }, 500);

        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`;
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { text: 'Extract all readable text from this desk note or photo accurately. Preserve line breaks. Return ONLY the extracted text with no markdown fences or extra commentary.' },
                { inline_data: { mime_type: mimeType, data: imageBase64 } }
              ]
            }]
          })
        });

        const data: any = await resp.json();
        const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('')?.trim() || '';
        if (!text) return c.json({ error: data?.error?.message || 'No text found in image' }, 422);
        return c.json({ text });
      } catch (e: any) {
        return c.json({ error: e?.message || 'OCR failed' }, 500);
      }
    });

    this.app.post('/api/transcribe', async (c) => {
  try {
    const apiKey = (c.env as any)?.GEMINI_API_KEY;
    if (!apiKey) {
      return c.json({ success: false, message: 'GEMINI_API_KEY not set in Cloudflare' }, 500);
    }

    const body = await c.req.json();
    const audioBase64: string = body.audioBase64 || '';
    const mimeType: string = body.mimeType || 'audio/mp4';
    const lang: string = body.lang || 'en-IN';
    const rawTranscript: string = (body.transcript || '').trim();
    const userName: string = (body.userName || '').trim();
    const chunkMode: boolean = Boolean(body.chunkMode);

    if (!audioBase64 && !rawTranscript) {
      return c.json({ success: false, message: 'No audio or transcript provided' }, 400);
    }

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;

    // Fast path: live 12-second audio chunk -> transcript text only
    if (chunkMode && audioBase64) {
      const chunkPrompt = `Transcribe ONLY the spoken words in this short meeting audio clip (language hint: ${lang}, may mix English/Hindi/Telugu).
Label distinct voices concisely as "Speaker 1:", "Speaker 2:", etc. if multiple people speak.
If there is only silence, music, or unintelligible background noise with no clear speech, return an empty string "".
Do NOT add any commentary, intro, or summary.`;

      const res = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: chunkPrompt },
              { inline_data: { mime_type: mimeType, data: audioBase64 } }
            ]
          }],
          generationConfig: { temperature: 0.1 }
        })
      });

      const data: any = await res.json();
      if (!res.ok) {
        return c.json({ success: false, message: data?.error?.message || 'Gemini chunk error' }, 500);
      }
      const chunkText = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
      const cleaned = (chunkText === '""' || chunkText.toLowerCase() === 'none' || chunkText.toLowerCase() === '[silence]') ? '' : chunkText;
      return c.json({ success: true, transcript: cleaned });
    }

    // Full analysis path -> structured 3-tab JSON
    const forMeRule = userName
      ? `The listener's name is "${userName}". Extract ONLY items specifically directed at, mentioning, or assigned to "${userName}" (questions asked to them, tasks/actions they must take, deadlines, or direct mentions). Use clear bullet points. If nothing in the meeting is directed at "${userName}", write: "No direct mentions or action items found for ${userName}."`
      : `No personal name was provided. List any clear action items or direct questions aimed at the listener if obvious, otherwise write: "Tap the 👤 Name button at the top to save your name so AI can highlight tasks meant specifically for you."`;

    const promptText = audioBase64
      ? `You are an expert meeting assistant. Listen to this meeting audio (primary language hint: ${lang}, may include English/Hindi/Telugu mix).
Return a JSON object with exactly three string fields:
1. "forMe": ${forMeRule}
2. "summaryPlan": Write a structured, detailed meeting summary with:
   - 📌 KEY DISCUSSION POINTS (concise bullets)
   - ✅ DECISIONS MADE
   - 🚀 PLAN OF ACTION (owner + task + timeline if mentioned)
3. "transcript": Full clean speaker-by-speaker transcript labeling distinct voices as "Speaker 1:", "Speaker 2:", "Speaker 3:", etc. If a speaker's real name is clear from context, format as "Speaker 1 (Name):".`
      : `You are an expert meeting assistant. Analyze this raw meeting transcript:
---
${rawTranscript}
---
Return a JSON object with exactly three string fields:
1. "forMe": ${forMeRule}
2. "summaryPlan": Write a structured meeting summary with 📌 KEY DISCUSSION POINTS, ✅ DECISIONS MADE, and 🚀 PLAN OF ACTION.
3. "transcript": Clean, punctuated version of the transcript (preserving or labeling speakers if clear).`;

    const parts: any[] = [{ text: promptText }];
    if (audioBase64) {
      parts.push({ inline_data: { mime_type: mimeType, data: audioBase64 } });
    }

    const res = await fetch(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              forMe: { type: 'STRING' },
              summaryPlan: { type: 'STRING' },
              transcript: { type: 'STRING' }
            },
            required: ['forMe', 'summaryPlan', 'transcript']
          }
        }
      })
    });

    const data: any = await res.json();
    if (!res.ok) {
      return c.json({ success: false, message: data?.error?.message || 'Gemini API error' }, 500);
    }

    const rawOut = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    let parsed: any = {};
    try {
      parsed = JSON.parse(rawOut);
    } catch {
      parsed = { forMe: '', summaryPlan: rawOut, transcript: rawTranscript || rawOut };
    }

    const forMe = (parsed.forMe || '').trim();
    const summaryPlan = (parsed.summaryPlan || '').trim();
    const transcript = (parsed.transcript || '').trim();
    const notes = [
      forMe ? `🎯 FOR ${userName ? userName.toUpperCase() : 'ME'}\n${forMe}` : '',
      summaryPlan ? `📋 SUMMARY & PLAN\n${summaryPlan}` : '',
      transcript ? `🗣️ TRANSCRIPT\n${transcript}` : ''
    ].filter(Boolean).join('\n\n');

    return c.json({ success: true, forMe, summaryPlan, transcript, notes });
  } catch (err: any) {
    return c.json({ success: false, message: err?.message || 'Transcribe error' }, 500);
  }
});
    this.app.notFound((ctx) => {
      return ctx.json({ success: false, message: 'route not found, check docs at https://saavn.dev/docs' }, 404)
    })
  }

  private initializeErrorHandler() {
    this.app.onError((err, ctx) => {
      const error = err as HTTPException
      return ctx.json({ success: false, message: error.message }, error.status || 500)
    })
  }

  public getApp() {
    return this.app
  }
}
