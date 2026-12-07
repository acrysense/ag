import { defineConfig } from 'vite'
import path from 'node:path'
import fs from 'node:fs'
import { resolve, sep } from 'node:path'
import { globSync } from 'tinyglobby'
import Handlebars from 'handlebars'
import autoprefixer from 'autoprefixer'
import { format as formatCode } from 'prettier'

const APP_ROOT = resolve(import.meta.dirname, 'app')

// Браузеры — как было в Vite 7 (Vite 8 поднял минимум до Safari 16.4 / Chrome 111): не отрезаем
// iPhone на iOS 16.0–16.3. iOS — отдельной строкой: по ней и JS, и CSS (Lightning CSS) — без неё
// «safari16» считается только настольным и из CSS выпадают префиксы для iPhone
// (-webkit-text-size-adjust)
const BUILD_TARGET = ['chrome107', 'edge107', 'firefox104', 'safari16', 'ios16']
const ICONS_ROOT = resolve(APP_ROOT, 'assets/icons')
const SVG_SPRITE_ID = 'virtual:svg-icons-register'
const RESOLVED_SVG_SPRITE_ID = `\0${SVG_SPRITE_ID}`
let BASE: string = '/'

const isExternalLike = (p: string) =>
	!p || p.startsWith('#') || p.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(p)

const withBase = (p: string) => {
	if (isExternalLike(p)) return p
	const base = BASE.endsWith('/') ? BASE : BASE + '/'
	const norm = p.replace(/^\//, '')
	if (norm.startsWith(base.replace(/^\//, ''))) return p
	return base + norm
}

// Наведение только для мыши (как в ag-site): правила с :hover уходят в @media (hover: hover) —
// на телефоне после нажатия кнопка не остаётся «подсвеченной». Правила, которые сами показывают
// или прячут элемент (opacity, visibility, display), не трогаются: на телефоне такие элементы
// сейчас появляются по нажатию, и это поведение остаётся. Уже обёрнутые вручную
// (@media screen and (hover: hover)) — тоже.
function hoverOnly() {
	const params = '(hover: hover)'
	const reveals = new Set(['opacity', 'visibility', 'display'])
	return {
		postcssPlugin: 'hover-only',
		Rule(rule: any, { AtRule }: any) {
			if (!rule.selector.includes(':hover')) return
			for (let parent = rule.parent; parent; parent = parent.parent) {
				if (parent.type === 'atrule' && /hover:\s*hover/.test(parent.params)) return
			}
			if (rule.nodes?.some((node: any) => node.type === 'decl' && reveals.has(node.prop))) return
			const hover = rule.selectors.filter((s: string) => s.includes(':hover'))
			const rest = rule.selectors.filter((s: string) => !s.includes(':hover'))
			const media = new AtRule({ name: 'media', params })
			media.append(rule.clone({ selectors: hover }))
			if (!rest.length) return rule.replaceWith(media)
			rule.selectors = rest
			rule.after(media)
		},
	}
}
hoverOnly.postcss = true

function captureBase(mode: string, prefixPageLinks: boolean) {
	return {
		name: 'capture-base',
		enforce: 'pre',
		configResolved(cfg: any) {
			BASE = cfg.base || '/'
			console.log(
				`[capture-base] BASE=${BASE} mode=${mode} prefixPageLinks=${prefixPageLinks}`
			)
		},
	}
}

function fixSrcset(v: string) {
	return String(v)
		.split(',')
		.map((s) => {
			const part = s.trim()
			if (!part) return part
			const [url, ...rest] = part.split(/\s+/)
			const patched = withBase(url)
			return [patched, ...rest].join(' ')
		})
		.join(', ')
}

function prefixDataAttrs(html: string, fileName: string) {
	const RE =
		/\s(data-[\w:-]*?(?:src|href|poster)[\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi

	let changed = 0
	const samples: string[] = []

	const patched = html.replace(RE, (m, name, dq, sq, bare) => {
		const val = dq ?? sq ?? bare ?? ''
		const next = name.toLowerCase().includes('srcset') ? fixSrcset(val) : withBase(val)
		if (next !== val) {
			changed++
			if (samples.length < 6) samples.push(`${name}: ${val} → ${next}`)
		}
		const quoted = dq != null ? `"${next}"` : sq != null ? `'${next}'` : `"${next}"`
		return ` ${name}=${quoted}`
	})

	if (changed) {
		console.log(`[prefixDataAttrs] ${fileName}: changed=${changed}\n  ${samples.join('\n  ')}`)
	}

	return patched
}

function prefixPageLinks(html: string, fileName: string, enabled: boolean, mode: string) {
	if (!enabled) {
		console.log(`[prefixPageLinks] ${fileName}: skipped (mode=${mode})`)
		return html
	}

	const DISALLOW_FIRST_SEG = new Set([
		'assets',
		'fonts',
		'favicon',
		'images',
		'img',
		'videos',
		'media',
		'static',
		'@',
	])
	const EXT_BLOCK = new Set([
		'png',
		'jpg',
		'jpeg',
		'gif',
		'svg',
		'webp',
		'avif',
		'ico',
		'mp4',
		'webm',
		'mov',
		'ogg',
		'mp3',
		'wav',
		'woff',
		'woff2',
		'ttf',
		'otf',
		'eot',
		'css',
		'js',
		'json',
		'xml',
		'txt',
		'pdf',
		'webmanifest',
		'map',
	])

	let changed = 0
	const samples: string[] = []

	const patched = html.replace(/<a\b[^>]*?>/gi, (tag) => {
		return tag.replace(/\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i, (m, dq, sq, bare) => {
			const val = dq ?? sq ?? bare ?? ''

			if (isExternalLike(val)) return m
			if (!val.startsWith('/')) return m

			const base = BASE.endsWith('/') ? BASE : BASE + '/'
			if (val.replace(/^\//, '').startsWith(base.replace(/^\//, ''))) return m

			const [pathPart] = val.split(/[?#]/)
			const firstSeg = pathPart.replace(/^\//, '').split('/')[0].toLowerCase()
			if (DISALLOW_FIRST_SEG.has(firstSeg)) return m

			const last = pathPart.split('/').pop() || ''
			const ext = last.includes('.') ? last.split('.').pop()!.toLowerCase() : ''
			if (EXT_BLOCK.has(ext)) return m

			const next = withBase(val)
			if (next !== val) {
				changed++
				if (samples.length < 6) samples.push(`href: ${val} → ${next}`)
			}
			const quoted = dq != null ? `"${next}"` : sq != null ? `'${next}'` : `"${next}"`
			return ` href=${quoted}`
		})
	})

	// Страницы результатов разделов поиска в шапке (data-action="/employees.html" — списки ЛК):
	// на демо — с тем же префиксом, что ссылки страниц
	const withActions = patched.replace(/\sdata-action\s*=\s*"(\/[^"]*)"/gi, (m, val) => {
		if (isExternalLike(val)) return m
		const base = BASE.endsWith('/') ? BASE : BASE + '/'
		if (val.replace(/^\//, '').startsWith(base.replace(/^\//, ''))) return m
		const next = withBase(val)
		if (next !== val) {
			changed++
			if (samples.length < 6) samples.push(`data-action: ${val} → ${next}`)
		}
		return ` data-action="${next}"`
	})

	if (changed) {
		console.log(`[prefixPageLinks] ${fileName}: changed=${changed}\n  ${samples.join('\n  ')}`)
	}
	return withActions
}

function formatHtml(prefixLinks: boolean, mode: string) {
	return {
		name: 'format-html',
		apply: 'build',
		enforce: 'post',
		async writeBundle(options, bundle) {
			const outDir = options.dir || path.dirname(options.file || '')
			for (const fileName of Object.keys(bundle)) {
				if (!fileName.endsWith('.html')) continue

				const abs = path.join(outDir, fileName)
				if (!fs.existsSync(abs)) continue

				let html = await formatCode(fs.readFileSync(abs, 'utf8'), {
					parser: 'html',
					useTabs: true,
					tabWidth: 1,
					printWidth: 120,
					htmlWhitespaceSensitivity: 'ignore',
				})
				html = prefixDataAttrs(html, fileName)
				html = prefixPageLinks(html, fileName, prefixLinks, mode)
				fs.writeFileSync(abs, html)
			}
		},
	}
}

function copyStaticAssets() {
	const groups = [
		{
			dir: 'images',
			pattern: '**/*.{png,jpg,jpeg,gif,svg,webp,avif,ico}',
		},
		{
			dir: 'videos',
			pattern: '**/*.{mp4,webm,mov,ogg}',
		},
		{
			dir: 'lottie',
			pattern: '**/*.{json,lottie,png,jpg,jpeg,webp,avif,gif}',
		},
		{
			dir: 'json',
			pattern: '**/*.json',
		},
	]

	return {
		name: 'copy-static-assets',
		apply: 'build',
		closeBundle() {
			for (const { dir, pattern } of groups) {
				const srcDir = path.resolve(import.meta.dirname, `app/assets/${dir}`)
				const outDir = path.resolve(import.meta.dirname, `dist/assets/${dir}`)
				if (!fs.existsSync(srcDir)) continue

				const files = globSync(pattern, { cwd: srcDir })
				if (!files.length) continue

				fs.mkdirSync(outDir, { recursive: true })
				for (const rel of files) {
					const from = path.join(srcDir, rel)
					const to = path.join(outDir, rel)
					fs.mkdirSync(path.dirname(to), { recursive: true })
					fs.copyFileSync(from, to)
				}
				console.log(`[copy-static-assets] ${dir}: copied ${files.length} files`)
			}
		},
	}
}

function devPagesRouter() {
	const flattenKey = (relFromApp) =>
		relFromApp
			.replace(/^pages\//, '')
			.replace(/\([^)]*\)\//g, '')
			.replace(/\.html$/, '')
			.replace(/[\\/]/g, '-')

	const buildMap = () => {
		const files = globSync('pages/**/*.html', { cwd: APP_ROOT, absolute: true, dot: false })
		const map = new Map<string, string>()
		for (const abs of files) {
			const relFromApp = path.relative(APP_ROOT, abs).replace(/\\/g, '/')
			const direct = '/' + relFromApp.replace(/^pages\//, '')
			const flat = '/' + flattenKey(relFromApp) + '.html'

			map.set(direct, '/' + relFromApp)
			map.set(flat, '/' + relFromApp)
		}
		return map
	}

	return {
		name: 'dev-pages-router',
		apply: 'serve',
		configureServer(server) {
			let MAP = buildMap()
			server.watcher.on('add', (p) => p.endsWith('.html') && (MAP = buildMap()))
			server.watcher.on('unlink', (p) => p.endsWith('.html') && (MAP = buildMap()))

			// DEV-only mock of the AG-1 options endpoint (see docs/ag-1-options-endpoint.md).
			// Lets us test lazy-loaded selects/filters on the real ~2000-name volume before
			// the backend ships /ajax/options.php. Never bundled (apply: 'serve').
			server.middlewares.use('/ajax/options.php', (req, res) => {
				const q = new URL(req.url || '', 'http://localhost')
				const type = q.searchParams.get('type') || 'employee'
				const search = (q.searchParams.get('q') || '').trim().toLowerCase()
				const page = Math.max(1, parseInt(q.searchParams.get('page') || '1', 10) || 1)
				const size = Math.min(100, Math.max(1, parseInt(q.searchParams.get('size') || '50', 10) || 50))
				const counts: Record<string, number> = { employee: 2280, pharmacy: 155, manager: 15, company: 6 }
				const n = counts[type] ?? 100
				const F = ['Иванов', 'Петров', 'Сидорова', 'Кузнецова', 'Смирнов', 'Попова', 'Соколов', 'Лебедева', 'Козлов', 'Новикова']
				const label = (i: number) =>
					type === 'pharmacy' ? `Аптека №${i + 1}`
					: type === 'company' ? ['Аптека групп Центр', 'Аптека групп Юг', 'Аптека групп Север', 'Аптека групп Запад', 'Либерти-Фарм', 'Синтекс'][i % 6]
					: `${F[i % F.length]} ${String.fromCharCode(1040 + (i % 32))}. ${String.fromCharCode(1040 + ((i * 7) % 32))}. (${i + 1})`
				const all = Array.from({ length: n }, (_, i) => ({ value: `id-${type}-${i}`, label: label(i) }))
				const filtered = search ? all.filter((o) => o.label.toLowerCase().includes(search)) : all
				const start = (page - 1) * size
				const items = filtered.slice(start, start + size)
				res.setHeader('Content-Type', 'application/json; charset=utf-8')
				res.end(JSON.stringify({ items, total: filtered.length, page, size, hasMore: start + size < filtered.length }))
			})

			server.middlewares.use((req, _res, next) => {
				const url = (req.url || '/').split('?')[0]

				if (
					url.startsWith('/assets/') ||
					url.startsWith('/fonts/') ||
					url.startsWith('/favicon/') ||
					url.startsWith('/@')
				)
					return next()

				if (url === '/') {
					req.url = '/pages/index.html'
					return next()
				}

				if (MAP.has(url)) {
					req.url = MAP.get(url)!
					return next()
				}

				if (!/\.[a-z0-9]+$/i.test(url)) {
					const withHtml = url.replace(/\/+$/, '') + '.html'
					if (MAP.has(withHtml)) {
						req.url = MAP.get(withHtml)!
						return next()
					}
				}

				const candidate = '/pages' + (/\.[a-z0-9]+$/i.test(url) ? url : url + '.html')
				if (fs.existsSync(path.resolve(APP_ROOT, candidate.replace(/^\//, '')))) {
					req.url = candidate
				}

				next()
			})
		},
	}
}

function loadJSON(p: string) {
	try {
		return JSON.parse(fs.readFileSync(p, 'utf8'))
	} catch (e: any) {
		if (e?.code !== 'ENOENT') {
			console.error('[site.config.json] parse/load error:', e?.message, 'at', p)
		}
		return null
	}
}

function outNameFromHtmlPath(absHtmlPath: string) {
	const appRoot = resolve(import.meta.dirname, 'app') + sep
	const rel = absHtmlPath.startsWith(appRoot) ? absHtmlPath.slice(appRoot.length) : absHtmlPath

	const clean = rel.replace(/^[/\\]+/, '')

	return clean
		.replace(/^pages[\\/]/, '')
		.replace(/\([^)]*\)[\\/]/g, '')
		.replace(/\.html$/, '')
		.replace(/[\\/]/g, '-')
}

// Служебные страницы (dev/pages.html — «Страницы вёрстки») — только в dev и демо, как на ag-site
const DEV_PAGES_GLOB = 'pages/dev/**'

function getHtmlInputs(mode: string) {
	const files = globSync('pages/**/*.html', {
		cwd: APP_ROOT,
		dot: false,
		ignore: mode === 'cms' ? [DEV_PAGES_GLOB] : [],
	})
	const inputs: Record<string, string> = {}
	for (const file of files) {
		const name = file
			.replace(/^pages\//, '')
			.replace(/\([^)]*\)\//g, '')
			.replace(/\.html$/, '')
			.replace(/[\\/]/g, '-')
		if (inputs[name]) {
			throw new Error(`HTML output collision for "${name}.html": ${inputs[name]} and ${file}`)
		}
		inputs[name] = resolve(APP_ROOT, file)
	}
	return inputs
}

function handlebarsPlugin({ partialDirectory, helpers, context }) {
	const hbs = Handlebars.create()
	const partialNames = new Set<string>()
	const partialRoot = resolve(partialDirectory)

	for (const [name, helper] of Object.entries(helpers || {})) {
		hbs.registerHelper(name, helper)
	}

	function isPartialFile(file: string) {
		const absoluteFile = resolve(file)
		return (
			absoluteFile.startsWith(`${partialRoot}${sep}`) && /\.(?:hbs|html)$/i.test(absoluteFile)
		)
	}

	function registerPartials(pluginContext?) {
		for (const name of partialNames) hbs.unregisterPartial(name)
		partialNames.clear()

		const files = globSync('**/*.{hbs,html}', { cwd: partialRoot, absolute: true }).sort()
		for (const file of files) {
			const name = path
				.relative(partialRoot, file)
				.replace(/\\/g, '/')
				.replace(/\.(?:hbs|html)$/i, '')
			hbs.registerPartial(name, fs.readFileSync(file, 'utf8'))
			partialNames.add(name)
			pluginContext?.addWatchFile(file)
		}
	}

	return {
		name: 'local-handlebars',
		buildStart() {
			registerPartials(this)
		},
		handleHotUpdate({ file, server }) {
			if (!isPartialFile(file)) return
			registerPartials()
			server.ws.send({ type: 'full-reload' })
			return []
		},
		transformIndexHtml: {
			order: 'pre',
			async handler(html, ctx) {
				registerPartials()
				const pagePath = ctx.filename || ctx.path
				const data = typeof context === 'function' ? await context(pagePath) : context
				return hbs.compile(html)(data)
			},
		},
	}
}

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function prefixSvgIds(svg: string, prefix: string) {
	const ids = [...svg.matchAll(/\bid=(['"])([^'"]+)\1/g)].map((match) => match[2])
	let result = svg

	for (const id of new Set(ids)) {
		const nextId = `${prefix}-${id}`
		const escapedId = escapeRegExp(id)
		result = result
			.replace(new RegExp(`(\\bid=(['"]))${escapedId}(['"])`, 'g'), `$1${nextId}$3`)
			.replace(new RegExp(`url\\(#${escapedId}\\)`, 'g'), `url(#${nextId})`)
			.replace(
				new RegExp(`((?:href|xlink:href)=(['"]))#${escapedId}(['"])`, 'g'),
				`$1#${nextId}$3`
			)
	}

	return result
}

function createSvgSymbol(file: string) {
	const relativePath = path.relative(ICONS_ROOT, file).replace(/\\/g, '/')
	const symbolId = `icon-${relativePath.replace(/\.svg$/i, '').replace(/[^a-z0-9_-]+/gi, '-')}`
	const source = fs.readFileSync(file, 'utf8').trim()
	const match = source.match(/^<svg\b([^>]*)>([\s\S]*?)<\/svg>\s*$/i)

	if (!match) throw new Error(`Invalid SVG icon: ${relativePath}`)

	const attributes = match[1].replace(
		/\s(?:xmlns(?::xlink)?|width|height)\s*=\s*(?:"[^"]*"|'[^']*')/gi,
		''
	)
	const content = prefixSvgIds(match[2], symbolId)

	return `<symbol id="${symbolId}"${attributes}>${content}</symbol>`
}

// Спрайт иконок — отдельный файл assets/icons/sprite.svg, как на ag-site (в dev отдаётся
// сервером, в сборке кладётся в dist). Иконки в разметке — <use href="…/sprite.svg#icon-имя">:
// рисуются без JS, файл кешируется браузером. Путь к файлу — {{@root.sprite}} в шаблонах и
// <html data-icons> для иконок из JS (utils/icon.js).
const SPRITE_FILE = 'assets/icons/sprite.svg'

function buildSymbols() {
	return globSync('**/*.svg', { cwd: ICONS_ROOT, absolute: true }).sort().map(createSvgSymbol).join('')
}

function buildSprite() {
	// Без комментариев и лишних пробелов между тегами: файл грузится на каждой странице
	return `<svg xmlns="http://www.w3.org/2000/svg">${buildSymbols()}</svg>`
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/>\s+</g, '><')
		.replace(/\s{2,}/g, ' ')
}

// Прежний способ — спрайт, встроенный в страницу скриптом (virtual:svg-icons-register в app.js):
// на нём держится текущая разметка бэка (<use href="#icon-…">). Убрать, когда бэк перейдёт на
// ссылки на файл.
function svgSpritePlugin() {
	return {
		name: 'local-svg-sprite',
		resolveId(id: string) {
			if (id === SVG_SPRITE_ID) return RESOLVED_SVG_SPRITE_ID
		},
		load(id: string) {
			if (id !== RESOLVED_SVG_SPRITE_ID) return

			const files = globSync('**/*.svg', { cwd: ICONS_ROOT, absolute: true }).sort()
			files.forEach((file) => this.addWatchFile(file))
			const symbols = buildSymbols()
			const sprite = symbols
				? `<svg id="svg-icon-sprite" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">${symbols}</svg>`
				: ''

			return `
				const sprite = ${JSON.stringify(sprite)};
				const spriteId = 'svg-icon-sprite';
				function mountSprite() {
					document.getElementById(spriteId)?.remove();
					if (!sprite || !document.body) return;
					const template = document.createElement('template');
					template.innerHTML = sprite;
					document.body.prepend(template.content.firstElementChild);
				}
				if (document.readyState === 'loading') {
					document.addEventListener('DOMContentLoaded', mountSprite, { once: true });
				} else {
					mountSprite();
				}
				if (import.meta.hot) import.meta.hot.dispose(() => document.getElementById(spriteId)?.remove());
			`
		},
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				if (req.url?.split('?')[0] !== `/${SPRITE_FILE}`) return next()
				res.setHeader('Content-Type', 'image/svg+xml')
				res.setHeader('Cache-Control', 'no-cache')
				res.end(buildSprite())
			})
		},
		handleHotUpdate({ file, server }) {
			if (file.startsWith(ICONS_ROOT) && file.endsWith('.svg')) {
				const module = server.moduleGraph.getModuleById(RESOLVED_SVG_SPRITE_ID)
				if (module) server.moduleGraph.invalidateModule(module)
				server.ws.send({ type: 'full-reload' })
				return []
			}
		},
		generateBundle() {
			this.emitFile({ type: 'asset', fileName: SPRITE_FILE, source: buildSprite() })
		},
	}
}

// Список страниц вёрстки для навигации при показе: страница «Страницы» (dev/pages.html) и кнопка
// «Страницы» на страницах демо (pages/dev/pages-nav.js). Собирается из app/pages/*.html и поля nav
// в <page>.page.json ({ group, title, order, note }); в dev отдаётся сервером, в демо-сборке лежит
// файлом. В сборку для CMS не попадает (там нет ни списка, ни кнопки).
const PAGES_INDEX_FILE = 'dev-pages.json'

function buildPagesIndex(dev: boolean) {
	const pages = globSync('pages/*.html', { cwd: APP_ROOT })
		.map((rel) => {
			const name = path.basename(rel, '.html')
			const cfg = loadJSON(resolve(APP_ROOT, 'pages', `${name}.page.json`)) || {}
			const nav = cfg.nav || {}
			return {
				name,
				url: withBase(`/${name}.html`),
				title: nav.title || String(cfg.title || name).split(' — ')[0],
				group: nav.group || 'Прочее',
				order: Number.isFinite(nav.order) ? nav.order : 999,
				note: nav.note || '',
			}
		})
		.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'ru'))
	return JSON.stringify({
		pagesUrl: withBase(dev ? '/dev/pages.html' : '/dev-pages.html'),
		// Витрина компонентов: в dev и на демо (в сборку для CMS список не попадает вовсе)
		showcaseUrl: withBase(dev ? '/dev/ui.html' : '/dev-ui.html'),
		pages,
	})
}

function pagesIndexPlugin(mode: string) {
	if (mode === 'cms') return null
	return {
		name: 'local-pages-index',
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				if (req.url?.split('?')[0] !== `/${PAGES_INDEX_FILE}`) return next()
				res.setHeader('Content-Type', 'application/json; charset=utf-8')
				res.setHeader('Cache-Control', 'no-cache')
				res.end(buildPagesIndex(true))
			})
		},
		generateBundle() {
			this.emitFile({
				type: 'asset',
				fileName: PAGES_INDEX_FILE,
				source: buildPagesIndex(false),
			})
		},
	}
}

function flattenPagesToRoot() {
	return {
		name: 'flatten-pages-to-root',
		apply: 'build',
		enforce: 'post',
		generateBundle(_: any, bundle: Record<string, any>) {
			for (const [fileName, asset] of Object.entries(bundle)) {
				if (asset?.type !== 'asset' || !fileName.endsWith('.html')) continue
				if (!fileName.startsWith('pages/')) continue

				// То же правило, что в getHtmlInputs и dev-роутере: pages/dev/pages.html → dev-pages.html
				const newName = fileName
					.replace(/^pages\//, '')
					.replace(/\([^)]*\)\//g, '')
					.replace(/\//g, '-')
				const source = String(asset.source ?? '')

				this.emitFile({ type: 'asset', fileName: newName, source })
				delete bundle[fileName]
			}
		},
	}
}

export default defineConfig(({ mode }) => {
	const prefixPageLinks = mode !== 'cms'

	return {
		root: APP_ROOT,
		base: process.env.BASE || '/',
		publicDir: resolve(import.meta.dirname, 'public'),
		resolve: { alias: { '@': resolve(import.meta.dirname, 'app') } },

		build: {
			outDir: resolve(import.meta.dirname, 'dist'),
			emptyOutDir: true,
			cssCodeSplit: true,
			manifest: 'manifest.json',
			target: BUILD_TARGET,
			// CSS сжимает esbuild, как в Vite 7: Lightning CSS (по умолчанию в Vite 8) сокращает числа до
			// 6 знаков, а у ЛК размеры через vw — 10px на 1920 становились 9.98px (шаг 1/64 px), на
			// длинных списках набегали пиксели. Для этого esbuild — в devDependencies
			cssMinify: 'esbuild',
			rolldownOptions: {
				input: getHtmlInputs(mode),
				// Без отчёта о долгих плагинах: дольше всех — format-html (Prettier по HTML), так задумано
				checks: { bundlerTimings: false },
				output: {
					entryFileNames: 'assets/js/[name]-[hash].js',
					chunkFileNames: 'assets/js/[name]-[hash].js',
					assetFileNames: ({ name }) => {
						const ext = (name?.split('.').pop() || '').toLowerCase()
						if (/png|jpe?g|gif|svg|webp|avif|ico/.test(ext))
							return 'assets/images/[name]-[hash][extname]'
						if (/mp4|webm|mov|ogg/.test(ext))
							return 'assets/videos/[name]-[hash][extname]'
						if (/woff2?|ttf|otf|eot/.test(ext))
							return 'assets/fonts/[name]-[hash][extname]'
						if (ext === 'css') return 'assets/css/[name]-[hash][extname]'
						return 'assets/[name]-[hash][extname]'
					},
				},
			},
			sourcemap: false,
		},

		plugins: [
			captureBase(mode, prefixPageLinks),
			devPagesRouter(),
			handlebarsPlugin({
				partialDirectory: resolve(import.meta.dirname, 'app/components'),
				helpers: {
					asset(v: any) {
						return typeof v === 'string' ? withBase(v) : v
					},
					attrs(obj: any) {
						if (!obj || typeof obj !== 'object') return ''
						const urlish = new Set([
							'href',
							'src',
							'poster',
							'srcset',
							'data-src',
							'data-src-mp4',
							'data-src-webm',
							'data-src-mp4-mobile',
							'data-src-mp4-desktop',
							'data-src-mobile',
							'data-src-desktop',
						])
						return Object.entries(obj)
							.filter(([_, v]) => v !== null && v !== undefined && v !== false)
							.map(([k, v]) => {
								let val = v
								if (typeof v === 'string') {
									if (k === 'srcset') val = fixSrcset(v)
									else if (urlish.has(k)) val = withBase(v)
								}
								return `${k}="${String(val).replace(/"/g, '&quot;')}"`
							})
							.join(' ')
					},
					default(v: any, fb: any) {
						return v !== undefined && v !== null && v !== '' ? v : fb
					},
					add(a: any, b: any) {
						return Number(a) + Number(b)
					},
					obj(...args) {
						const options = args[args.length - 1]
						const hasOptions =
							options && typeof options === 'object' && 'hash' in options
						const params = hasOptions ? args.slice(0, -1) : args

						if (hasOptions && options.hash && Object.keys(options.hash).length) {
							return options.hash
						}

						if (
							params.length &&
							params.every((x) => x && typeof x === 'object' && !Array.isArray(x))
						) {
							return Object.assign({}, ...params)
						}

						const out = {}
						for (let i = 0; i < params.length; i += 2) {
							const k = params[i]
							const v = params[i + 1]
							if (k != null) out[String(k)] = v
						}
						return out
					},
					arr(...args: any[]) {
						args.pop()
						return args
					},
					and(...args: any[]) {
						args.pop()
						return args.every(Boolean)
					},
					eq(a: any, b: any) {
						return a === b
					},
					cls(cond: any, token: string) {
						return cond ? ` ${token}` : ''
					},
					// склейка строк для id и name полей в повторяющихся строках: (concat "equip-" id "-name")
					concat(...args: any[]) {
						return args.slice(0, -1).join('')
					},
					json(v: any) {
						return JSON.stringify(v)
					},
					striptags(v: any) {
						return String(v ?? '').replace(/<[^>]*>/g, '')
					},
					or(...args: any[]) {
						args.pop()
						for (const v of args) if (v) return v
						return ''
					},
					isSet(...args: any[]) {
						args.pop()
						const v = args[0]
						if (v === undefined || v === null) return false
						if (typeof v === 'string') return v.trim() !== ''
						if (Array.isArray(v)) return v.length > 0
						if (typeof v === 'object') return Object.keys(v).length > 0
						return true
					},
					isEmpty(...args: any[]) {
						args.pop()
						const v = args[0]
						if (v === undefined || v === null) return true
						if (typeof v === 'string') return v.trim() === ''
						if (Array.isArray(v)) return v.length === 0
						if (typeof v === 'object') return Object.keys(v).length === 0
						return false
					},
					not(v: any) {
						return !v
					},
					// Инициалы по имени: «Волкова Анна» → «ВА» — как на ag-site (шапка и меню сайта)
					initials(name: any) {
						return String(name || '')
							.trim()
							.split(/\s+/)
							.slice(0, 2)
							.map((word) => word[0] || '')
							.join('')
							.toUpperCase()
					},
				},

				context: (htmlPath) => {
					const site = loadJSON(resolve(import.meta.dirname, 'site.config.json')) || {}
					const absoluteHtmlPath = htmlPath.startsWith(APP_ROOT)
						? htmlPath
						: resolve(APP_ROOT, htmlPath.replace(/^[/\\]+/, ''))

					const baseMeta = [
						{ charset: 'utf-8' },
						// maximum-scale=1: iOS Safari otherwise auto-zooms the page when a text
						// input smaller than 16px gets focus and never zooms back, leaving the
						// form stuck enlarged. Our design uses 14px inputs; capping the scale
						// kills that focus-zoom across every field without bumping font sizes.
						// Trade-off: no pinch-zoom on mobile (acceptable for this ERP UI).
						{ name: 'viewport', content: 'width=device-width, initial-scale=1, maximum-scale=1' },
						...(Array.isArray(site.meta) ? site.meta : []).filter(
							(m: any) => !('charset' in m) && m?.name !== 'viewport'
						),
					]

					const linksAll = Array.isArray(site.link) ? site.link : []
					const linkPreload = linksAll.filter((l: any) => l?.rel === 'preload')
					const linkOther = linksAll.filter((l: any) => l?.rel !== 'preload')

					const outName = outNameFromHtmlPath(absoluteHtmlPath)
					const pageJsonPath = absoluteHtmlPath.replace(/\.html$/, '.page.json')
					const pageCfg = loadJSON(pageJsonPath) || {}

					const title = pageCfg.title || site.seoDefaults?.title || site.siteName || ''
					const description = pageCfg.description || site.seoDefaults?.description || ''
					const ogImage = pageCfg.ogImage || site.seoDefaults?.ogImage || ''
					const twitterCard =
						pageCfg.twitterCard ||
						site.seoDefaults?.twitterCard ||
						'summary_large_image'

					let canonical = pageCfg.canonical || ''
					if (!canonical && site.siteUrl) {
						canonical = new URL(
							outName === 'index' ? '/' : `/${outName}.html`,
							site.siteUrl
						).toString()
					}

					return {
						site,
						lang: site.lang || 'ru',

						baseMeta,
						meta: [],
						linkPreload,
						linkOther,

						page: { canonical },
						head: { title, description, ogImage, twitterCard },
						// Демо и dev (не --mode cms): кнопка «Страницы» (pages/dev/pages-nav.js) — в шаблон
						// для Битрикса не попадает
						demo: mode !== 'cms',
						// Раздел поиска в шапке, выбранный при открытии (страница списка — её раздел):
						// "searchSection" в <page>.page.json
						searchSection: pageCfg.searchSection || '',
						// Данные блоков страницы: "data" в <page>.page.json (как на ag-site)
						data: pageCfg.data || {},
						// Файл спрайта иконок: <use href="{{@root.sprite}}#icon-…">, <html data-icons>
						sprite: withBase(`/${SPRITE_FILE}`),
					}
				},
			}),
			svgSpritePlugin(),
			pagesIndexPlugin(mode),
			flattenPagesToRoot(),
			formatHtml(prefixPageLinks, mode),
			copyStaticAssets(),
		].filter(Boolean),

		css: {
			devSourcemap: true,
			postcss: {
				plugins: [autoprefixer(), hoverOnly()],
			},
		},
	}
})
