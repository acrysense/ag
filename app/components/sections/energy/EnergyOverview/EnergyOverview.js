// Обзор энергопотребления (концепт): период из фильтра применяется ко всей странице — плитки,
// график, списки (топ-20, удельный расход, резкий рост), таблица и карта аптек.
// Данные — помесячно по каждой аптеке (script[data-energy-data]): months ['ГГГГ-ММ'], tariff,
// cities [{ name, lat, lng }], pharmacies [{ name, loc, city, brand, address, area, lat, lng, href,
// norm [], fact [], pay [] }] — массивы по месяцам из months (pay: null — ещё не оплачено).
// В Bitrix фильтр — GET-форма (period, from, to), блоки считает сервер; здесь пересчёт на месте.
// Таблицу и график скрипт пересоздаёт целиком: старые размонтирует, новые монтирует наблюдатель
// в app.js. Карта (Leaflet) грузится при первом открытии вида «Карта».

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
const SHORT = ['Янв.', 'Фев.', 'Мар.', 'Апр.', 'Май', 'Июн.', 'Июл.', 'Авг.', 'Сен.', 'Окт.', 'Ноя.', 'Дек.']
const PRESETS = { year: 12, quarter: 3, month: 1 }
const TOP = 20
const VISIBLE = 10
const GROWTH = 0.5
const NORM_HINT = '2,5 кВт·ч в час на 100 м² летом'

const nf = (n, digits = 0) =>
	Number(n).toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const signed = (n) => (n > 0 ? `+${nf(n)}` : n < 0 ? `−${nf(-n)}` : '0')
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const esc = (s) =>
	String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const sum = (arr, a, b) => {
	let s = 0
	for (let i = a; i <= b; i++) s += arr[i] || 0
	return s
}
// таблица: зелёный — меньше нормы, без цвета — до 1,3, жёлтый — 1,3–1,8, красный — больше 1,8
const tableTone = (r) => (r > 1.8 ? 'red' : r >= 1.3 ? 'yellow' : r < 1 ? 'green' : '')
// карта и плитки: до 1,3 — всё в порядке
const mapTone = (r) => (r > 1.8 ? 'red' : r >= 1.3 ? 'yellow' : 'green')

const monthName = (key) => `${MONTHS[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`
const monthShort = (key) => `${SHORT[Number(key.slice(5)) - 1]} ${key.slice(2, 4)}`

function periodLabel(months, a, b) {
	if (a === b) return cap(monthName(months[a]))
	const [from, to] = [months[a], months[b]]
	if (from.slice(0, 4) === to.slice(0, 4)) return `${cap(MONTHS[Number(from.slice(5)) - 1])} – ${monthName(to)}`
	return `${cap(monthName(from))} – ${monthName(to)}`
}

function readData(root) {
	try {
		return JSON.parse(root.querySelector('[data-energy-data]')?.textContent || 'null')
	} catch {
		return null
	}
}

export default function EnergyOverview(root) {
	const data = readData(root)
	if (!data?.months?.length || !Array.isArray(data.pharmacies)) return

	const { months, pharmacies } = data
	const last = months.length - 1
	const form = root.querySelector('[data-energy-period]')
	const range = root.querySelector('[data-energy-range]')
	const label = root.querySelector('[data-energy-period-label]')
	const tiles = root.querySelector('[data-energy-tiles]')
	let chart = root.querySelector('.energy-chart__chart')
	const tableHolder = root.querySelector('[data-energy-table]')
	const lists = [...root.querySelectorAll('[data-energy-list]')]
	const views = [...root.querySelectorAll('[data-energy-view]')]
	const exportLink = root.querySelector('[data-energy-export]')
	const mapEl = root.querySelector('[data-energy-map]')
	const mapStatus = root.querySelector('[data-energy-map-status]')
	const citySelect = root.querySelector('select[name="city"]')
	const legend = Object.fromEntries([...root.querySelectorAll('[data-energy-legend]')].map((el) => [el.dataset.energyLegend, el]))

	let rows = []
	let map = null
	let mapLoading = null
	let disposed = false

	// --- период из формы: пресет — последние 12 / 3 / 1 месяц, диапазон — месяцы «с — по» ---
	const indexOf = (key, fallback) => {
		const i = months.indexOf(key)
		return i < 0 ? fallback : i
	}
	function currentPeriod() {
		const period = form?.elements.period?.value || 'year'
		if (period === 'range') {
			let a = indexOf(form.elements.from?.value, last - 11)
			let b = indexOf(form.elements.to?.value, last)
			if (a > b) [a, b] = [b, a]
			return { period, a, b }
		}
		const n = PRESETS[period] || 12
		return { period, a: Math.max(0, last - n + 1), b: last }
	}

	// --- расчёт по аптекам за период ---
	function compute(a, b) {
		const hasPrev = a - 12 >= 0
		return pharmacies.map((p) => {
			const norm = sum(p.norm, a, b)
			const fact = sum(p.fact, a, b)
			const pay = sum(p.pay, a, b)
			const prev = hasPrev ? sum(p.fact, a - 12, b - 12) : null
			const ratio = norm ? fact / norm : 0
			return {
				p,
				norm,
				fact,
				pay,
				calc: Math.round(fact * data.tariff),
				ratio,
				specific: p.area ? fact / p.area : 0,
				prev,
				growth: prev ? fact / prev - 1 : null,
			}
		})
	}

	// --- плитки ---
	function renderTiles(list) {
		if (!tiles) return
		const norm = list.reduce((s, r) => s + r.norm, 0)
		const fact = list.reduce((s, r) => s + r.fact, 0)
		const pay = list.reduce((s, r) => s + r.pay, 0)
		const calc = list.reduce((s, r) => s + r.calc, 0)
		const ratio = norm ? fact / norm : 0
		const over = list.filter((r) => r.ratio >= 1.3).length
		const red = list.filter((r) => r.ratio > 1.8).length
		const items = [
			{ label: 'Норма', value: nf(norm), unit: 'кВт·ч', text: NORM_HINT },
			{
				label: 'Факт',
				value: nf(fact),
				unit: 'кВт·ч',
				text: ratio > 1 ? `в ${nf(ratio, 2)} раза больше нормы` : `${nf(ratio, 2)} от нормы`,
				tone: ratio > 1.8 ? 'red' : ratio > 1 ? 'yellow' : 'green',
			},
			{ label: 'Перерасход от 1,3 раза', value: nf(over), unit: `из ${nf(list.length)} аптек`, text: `из них от 1,8 раза — ${nf(red)}`, tone: over ? 'red' : '' },
			{ label: 'Оплачено', value: nf(pay), unit: 'руб.', text: `по тарифу — ${nf(calc)} руб.` },
		]
		tiles.innerHTML = items
			.map(
				(t) =>
					`<li class="energy-summary__item"><span class="energy-summary__label">${esc(t.label)}</span><span class="energy-summary__value">${esc(t.value)} <span class="energy-summary__unit">${esc(t.unit)}</span></span><span class="energy-summary__hint${t.tone ? ` energy-summary__hint--${t.tone}` : ''}">${esc(t.text)}</span></li>`
			)
			.join('')
	}

	// --- график: пересоздаём узел с новым конфигом ---
	function renderChart(a, b) {
		if (!chart?.isConnected) return
		const config = JSON.parse(chart.querySelector('[data-chart-config]')?.textContent || '{}')
		const idx = []
		for (let i = a; i <= b; i++) idx.push(i)
		config.categories = idx.map((i) => monthShort(months[i]))
		config.series = [
			{ name: 'Норма', data: idx.map((i) => pharmacies.reduce((s, p) => s + (p.norm[i] || 0), 0)) },
			{ name: 'Факт', data: idx.map((i) => pharmacies.reduce((s, p) => s + (p.fact[i] || 0), 0)) },
		]
		const next = chart.cloneNode(false)
		next.innerHTML = `<div data-chart-canvas></div><script type="application/json" data-chart-config>${JSON.stringify(config).replace(/</g, '\\u003c')}</script>`
		chart.replaceWith(next)
		chart = next
	}

	// --- списки ---
	function fillList(section, items, emptyText, count) {
		const ol = section.querySelector('[data-energy-list-items]')
		const empty = section.querySelector('[data-energy-list-empty]')
		const more = section.querySelector('[data-energy-list-more]')
		const counter = section.querySelector('[data-energy-list-count]')
		if (counter) counter.textContent = count == null ? '' : `· ${nf(count)}`
		ol.replaceChildren(
			...items.map((it, i) => {
				const li = document.createElement('li')
				li.className = 'energy-tops__item'
				if (i >= VISIBLE) li.hidden = true
				const rank = document.createElement('span')
				rank.className = 'energy-tops__rank'
				rank.textContent = String(i + 1)
				const main = document.createElement('span')
				main.className = 'energy-tops__main'
				const name = document.createElement('a')
				name.className = 'energy-tops__name'
				name.href = it.href
				name.textContent = it.name
				const meta = document.createElement('span')
				meta.className = 'energy-tops__meta'
				meta.textContent = it.meta
				main.append(name, meta)
				const value = document.createElement('span')
				value.className = `energy-tops__value${it.tone ? ` energy-tops__value--${it.tone}` : ''}`
				value.append(it.value)
				if (it.sub) {
					const sub = document.createElement('span')
					sub.className = 'energy-tops__sub'
					sub.textContent = it.sub
					value.append(sub)
				}
				li.append(rank, main, value)
				return li
			})
		)
		empty.hidden = items.length > 0
		empty.textContent = items.length ? '' : emptyText
		more.hidden = items.length <= VISIBLE
		more.setAttribute('aria-expanded', 'false')
		more.textContent = `Показать все ${nf(items.length)}`
	}

	function renderLists(list) {
		const item = (r, value, extra = {}) => ({
			name: r.p.name,
			href: r.p.href,
			meta: `${r.p.city} · ${r.p.loc}`,
			value,
			...extra,
		})
		lists.forEach((section) => {
			const key = section.dataset.energyList
			if (key === 'consumption') {
				const top = [...list].sort((x, y) => y.fact - x.fact).slice(0, TOP)
				fillList(section, top.map((r) => item(r, `${nf(r.fact)} кВт·ч`)), 'Нет данных за период')
			} else if (key === 'specific') {
				const top = list.filter((r) => r.p.area).sort((x, y) => y.specific - x.specific).slice(0, TOP)
				fillList(section, top.map((r) => item(r, `${nf(r.specific, 1)} кВт·ч/м²`)), 'Нет данных за период')
			} else if (key === 'growth') {
				const hasPrev = list.some((r) => r.prev != null)
				const up = list.filter((r) => r.growth != null && r.growth > GROWTH).sort((x, y) => y.growth - x.growth)
				fillList(
					section,
					up.map((r) => item(r, `+${nf(r.growth * 100)} %`, { tone: 'red', sub: `${nf(r.prev)} → ${nf(r.fact)} кВт·ч` })),
					hasPrev ? 'Ни у одной аптеки расход не вырос больше чем на 50 %' : 'За тот же период прошлого года данных нет — сравнить не с чем',
					hasPrev ? up.length : null
				)
			}
		})
	}

	const onMore = (e) => {
		const btn = e.target.closest('[data-energy-list-more]')
		if (!btn) return
		const ol = btn.closest('[data-energy-list]').querySelector('[data-energy-list-items]')
		const open = btn.getAttribute('aria-expanded') !== 'true'
		;[...ol.children].forEach((li, i) => {
			if (i >= VISIBLE) li.hidden = !open
		})
		btn.setAttribute('aria-expanded', String(open))
		btn.textContent = open ? 'Свернуть' : `Показать все ${nf(ol.children.length)}`
	}

	// --- таблица: новый корень DataTable с данными за период ---
	function renderTable(list) {
		if (!tableHolder) return
		const total = list.reduce(
			(t, r) => ({ norm: t.norm + r.norm, fact: t.fact + r.fact, calc: t.calc + r.calc, pay: t.pay + r.pay }),
			{ norm: 0, fact: 0, calc: 0, pay: 0 }
		)
		const config = {
			pageSize: 20,
			pageSizes: [20, 50, 100],
			totalRowClass: 'energy-table__total',
			rowHref: 'href',
			columns: [
				{ key: 'name', label: 'Аптека', sort: 'text', filterKey: 'pharmacy' },
				{ key: 'city', label: 'Город', sort: 'text' },
				{ key: 'loc', label: 'Локация', filterKey: 'location' },
				{ key: 'area', label: 'Площадь, м²', align: 'num', sort: 'number', card: false },
				{ key: 'norm', label: 'Норма, кВт·ч', align: 'num', sort: 'number' },
				{ key: 'fact', label: 'Факт, кВт·ч', align: 'num', sort: 'number' },
				{ key: 'dev', label: 'Отклонение, кВт·ч', align: 'num', sort: 'number', card: false },
				{ key: 'ratio', label: 'Факт / норма', type: 'score', toneKey: 'tone', align: 'num', sort: 'number' },
				{ key: 'calc', label: 'По тарифу, руб.', align: 'num', sort: 'number', card: false },
				{ key: 'pay', label: 'Оплачено, руб.', align: 'num', sort: 'number', card: false },
			],
			rows: [...list].sort((x, y) => y.ratio - x.ratio).map((r) => row(r)),
			totalRow: {
				name: 'Итого',
				norm: nf(total.norm),
				fact: nf(total.fact),
				dev: signed(total.fact - total.norm),
				ratio: nf(total.norm ? total.fact / total.norm : 0, 2),
				tone: '',
				calc: nf(total.calc),
				pay: nf(total.pay),
			},
		}
		const el = document.createElement('div')
		el.className = 'energy-places__table-inner'
		el.dataset.module = 'DataTable'
		el.dataset.path = 'components'
		el.setAttribute('data-data-table', '')
		const script = document.createElement('script')
		script.type = 'application/json'
		script.setAttribute('data-table-data', '')
		script.textContent = JSON.stringify(config)
		el.append(script)
		tableHolder.replaceChildren(el)
	}
	const row = (r) => ({
		name: r.p.name,
		city: r.p.city,
		loc: r.p.loc,
		area: nf(r.p.area, r.p.area % 1 ? 1 : 0),
		norm: nf(r.norm),
		fact: nf(r.fact),
		dev: signed(r.fact - r.norm),
		ratio: nf(r.ratio, 2),
		tone: tableTone(r.ratio),
		calc: nf(r.calc),
		pay: nf(r.pay),
		href: r.p.href,
	})

	// --- карта ---
	function mapPoints() {
		const city = citySelect?.value || ''
		return rows
			.filter((r) => !city || r.p.city === city)
			.map((r) => ({
				...row(r),
				brand: r.p.brand || '',
				address: r.p.address ? `${r.p.city}, ${r.p.address}` : '',
				lat: r.p.lat,
				lng: r.p.lng,
				mapTone: mapTone(r.ratio),
				area: `${row(r).area} м²`,
			}))
	}
	function renderMap(fit = false) {
		const points = mapPoints()
		;['green', 'yellow', 'red'].forEach((tone) => {
			if (legend[tone]) legend[tone].textContent = `· ${nf(points.filter((p) => p.mapTone === tone).length)}`
		})
		if (map) map.setPoints(points, fit)
	}
	function openMap() {
		if (map || mapLoading || !mapEl) return
		mapLoading = import('./energy-map.js')
			.then(({ createEnergyMap }) => {
				if (disposed) return
				mapStatus?.remove()
				map = createEnergyMap(mapEl)
				renderMap(true)
			})
			.catch(() => {
				if (disposed || !mapStatus) return
				mapStatus.textContent = 'Карта не загрузилась. Обновите страницу.'
			})
			.finally(() => {
				mapLoading = null
			})
	}

	function setView(view) {
		views.forEach((el) => {
			el.hidden = el.dataset.energyView !== view
		})
		if (exportLink) exportLink.hidden = view !== 'table'
		if (view === 'map') {
			if (map) map.refresh()
			else openMap()
		}
	}

	// --- всё вместе ---
	function update() {
		const { period, a, b } = currentPeriod()
		if (range) range.hidden = period !== 'range'
		if (label) label.textContent = periodLabel(months, a, b)
		rows = compute(a, b)
		renderTiles(rows)
		renderChart(a, b)
		renderLists(rows)
		renderTable(rows)
		renderMap()
	}

	// адрес страницы повторяет фильтр (как GET-форма): ссылку можно переслать
	function syncUrl() {
		const params = new URLSearchParams(window.location.search)
		const period = form?.elements.period?.value || 'year'
		params.set('period', period)
		if (period === 'range') {
			params.set('from', form.elements.from.value)
			params.set('to', form.elements.to.value)
		} else {
			params.delete('from')
			params.delete('to')
		}
		history.replaceState(history.state, '', `${window.location.pathname}?${params}${window.location.hash}`)
	}
	function readUrl() {
		const params = new URLSearchParams(window.location.search)
		const period = params.get('period')
		const radio = period && form?.querySelector(`input[name="period"][value="${CSS.escape(period)}"]`)
		if (radio) radio.checked = true
		;['from', 'to'].forEach((name) => {
			const value = params.get(name)
			const select = form?.elements[name]
			if (value && select && months.includes(value)) {
				select.value = value
				select.dispatchEvent(new Event('change', { bubbles: true }))
			}
		})
	}

	const onFilter = (e) => {
		if (e.target.name === 'period' || e.target.name === 'from' || e.target.name === 'to') {
			update()
			syncUrl()
		}
	}
	const onSubmit = (e) => {
		e.preventDefault()
		update()
	}
	const onView = (e) => {
		if (e.target.name === 'view') setView(e.target.value)
	}
	const onCity = () => renderMap(true)

	readUrl()
	update()
	form?.addEventListener('change', onFilter)
	form?.addEventListener('submit', onSubmit)
	root.addEventListener('change', onView)
	root.addEventListener('click', onMore)
	citySelect?.addEventListener('change', onCity)

	return () => {
		disposed = true
		form?.removeEventListener('change', onFilter)
		form?.removeEventListener('submit', onSubmit)
		root.removeEventListener('change', onView)
		root.removeEventListener('click', onMore)
		citySelect?.removeEventListener('change', onCity)
		map?.destroy()
		map = null
	}
}
