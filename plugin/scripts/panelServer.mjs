// Serves the real panel source (src/panel.ts, types stripped) to a browser, for the scripts that need
// one: preview.mjs (screenshots) and ui-check.mjs (behaviour). No build step, no dependencies.

import fs from 'node:fs'
import http from 'node:http'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import path from 'node:path'

// Lets the scripts import src/*.ts, whose relative imports carry no extension.
registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !path.extname(specifier)) {
      return next(`${specifier}.ts`, context)
    }
    return next(specifier, context)
  }
})

// Token values copied from Orca 1.4.308's own stylesheet (neutral, shadcn-style), so previews match the app.
export const ORCA_THEME_CSS = `
html.dark {
  color-scheme: dark;
  --orca-background: #0a0a0a;
  --orca-foreground: #f0f0f0;
  --orca-card: #171717;
  --orca-card-foreground: #f0f0f0;
  --orca-popover: #171717;
  --orca-popover-foreground: #f0f0f0;
  --orca-primary: #e5e5e5;
  --orca-primary-foreground: #171717;
  --orca-secondary: #262626;
  --orca-secondary-foreground: #f0f0f0;
  --orca-muted: #262626;
  --orca-muted-foreground: #acacac;
  --orca-accent: #404040;
  --orca-accent-foreground: #f0f0f0;
  --orca-destructive: #ef4444;
  --orca-destructive-foreground: #ffffff;
  --orca-border: #ffffff12;
  --orca-input: #ffffff1f;
  --orca-ring: #737373;
  --orca-radius: 8px;
  --orca-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  --orca-font-mono: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, monospace;
}
html.light {
  color-scheme: light;
  --orca-background: #ffffff;
  --orca-foreground: #0a0a0a;
  --orca-card: #ffffff;
  --orca-card-foreground: #0a0a0a;
  --orca-popover: #ffffff;
  --orca-popover-foreground: #0a0a0a;
  --orca-primary: #171717;
  --orca-primary-foreground: #fafafa;
  --orca-secondary: #f5f5f5;
  --orca-secondary-foreground: #171717;
  --orca-muted: #f5f5f5;
  --orca-muted-foreground: #696969;
  --orca-accent: #f5f5f5;
  --orca-accent-foreground: #171717;
  --orca-destructive: #dc2626;
  --orca-destructive-foreground: #ffffff;
  --orca-border: #e5e5e5;
  --orca-input: #e5e5e5;
  --orca-ring: #a1a1a1;
  --orca-radius: 8px;
  --orca-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  --orca-font-mono: ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, monospace;
}
`

function transpileTsForBrowser(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  const stripped = stripTypeScriptTypes(raw, { mode: 'strip' })
  const dir = path.dirname(filePath)
  return stripped.replace(
    /((?:from|import)\s*['"])(\.\.?\/[^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      if (path.extname(spec)) return match
      const candidate = path.resolve(dir, `${spec}.ts`)
      if (fs.existsSync(candidate)) {
        return `${prefix}${spec}.ts${suffix}`
      }
      return match
    }
  )
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8'
}

/** `pageHtml(name)` answers `/preview/<name>`; every other path is a file of `pluginDir`. */
export async function startPanelServer(pluginDir, pageHtml) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = decodeURIComponent(url.pathname)

    const scenarioMatch = /^\/preview\/([a-z0-9-]+)$/.exec(pathname)
    if (scenarioMatch) {
      const html = pageHtml(scenarioMatch[1])
      if (html === null) {
        res.writeHead(404)
        res.end('Unknown scenario')
        return
      }
      res.writeHead(200, { 'Content-Type': MIME['.html'] })
      res.end(html)
      return
    }

    const resolved = path.resolve(pluginDir, `.${pathname}`)
    if (!resolved.startsWith(pluginDir) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      res.writeHead(404)
      res.end('Not found')
      return
    }

    const ext = path.extname(resolved)
    if (ext === '.ts') {
      try {
        const code = transpileTsForBrowser(resolved)
        res.writeHead(200, { 'Content-Type': MIME['.ts'] })
        res.end(code)
      } catch (err) {
        console.error(`Failed to transpile ${resolved}:`, err)
        res.writeHead(500)
        res.end(String(err))
      }
      return
    }

    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
    fs.createReadStream(resolved).pipe(res)
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` }
}
