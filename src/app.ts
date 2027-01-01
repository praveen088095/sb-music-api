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
    this.app.post("/api/transcribe", async (ctx) => {
      try {
        const body = await ctx.req.json().catch(() => ({}))
        const audioBase64 = String(body?.audioBase64 || "").trim()
        const mimeType = String(body?.mimeType || "audio/mp4")
        const lang = String(body?.lang || "en-IN")
        const transcript = String(body?.transcript || "").trim()
        const key = (ctx.env as any)?.GEMINI_API_KEY
        if (!key) return ctx.json({ success: false, message: "GEMINI_API_KEY not set in Cloudflare" }, 500)

        const parts: any[] = audioBase64
          ? [
              { inlineData: { mimeType, data: audioBase64 } },
              { text: `Transcribe this meeting audio accurately (primary language hint: ${lang}, may include mixed English/Hindi/Telugu). Identify different voices and label them clearly as Speaker 1, Speaker 2, Speaker 3, etc. Output strictly in this format:\n\n📌 KEY POINTS & ACTION ITEMS\n- ...\n\n🗣️ MEETING TRANSCRIPT\nSpeaker 1: ...\nSpeaker 2: ...` }
            ]
          : [
              { text: "Clean up this live transcript. Fix grammar/punctuation, then output:\n\n📌 KEY POINTS\n- ...\n\n📝 CLEAN TRANSCRIPT\n...\n\nRaw transcript:\n" + transcript }
            ]
        if (!audioBase64 && !transcript) return ctx.json({ success: false, message: "No audio or transcript provided" }, 400)

        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${key}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents: [{ parts }] })
        })
        const data: any = await res.json()
        const notes = data?.candidates?.[0]?.content?.parts?.[0]?.text || transcript || ""
        if (!notes) return ctx.json({ success: false, message: data?.error?.message || "Empty AI response" }, 502)
        return ctx.json({ success: true, notes })
      } catch (e: any) {
        return ctx.json({ success: false, message: e?.message || "Transcribe failed" }, 500)
      }
    })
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
