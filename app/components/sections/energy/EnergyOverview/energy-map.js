import L from 'leaflet'
import './energy-map.scss'

// Карта аптек обзора энергопотребления: OpenStreetMap через Leaflet, без ключа.
// Точки — divIcon (кружок цвета тона), с клавиатуры: Tab по точкам, Enter — окно: название,
// бренд, адрес и строка таблицы; открыто с клавиатуры — фокус на ссылку в окне, Esc — окно закрывается, фокус
// возвращается на точку. Колесо мыши страницу не перехватывает: масштаб — кнопками.
// Для настоящих адресов на Яндекс.Картах нужен ключ и коммерческая лицензия.

const ROWS = [
	['loc', 'Локация'],
	['area', 'Площадь'],
	['norm', 'Норма, кВт·ч'],
	['fact', 'Факт, кВт·ч'],
	['dev', 'Отклонение, кВт·ч'],
	['ratio', 'Факт / норма'],
	['calc', 'По тарифу, руб.'],
	['pay', 'Оплачено, руб.'],
]

function popupContent(p) {
	const box = document.createElement('div')
	box.className = 'energy-map__popup'
	const head = document.createElement('div')
	head.className = 'energy-map__popup-head'
	const title = document.createElement('p')
	title.className = 'energy-map__popup-title'
	title.textContent = p.name
	head.append(title)
	// бренд и адрес — строками под названием: адрес бывает длинным, в строку «подпись — значение» не влезает
	;[p.brand, p.address].filter(Boolean).forEach((text) => {
		const line = document.createElement('p')
		line.className = 'energy-map__popup-meta'
		line.textContent = text
		head.append(line)
	})
	const list = document.createElement('dl')
	list.className = 'energy-map__popup-list'
	ROWS.forEach(([key, label]) => {
		const row = document.createElement('div')
		row.className = 'energy-map__popup-row'
		const dt = document.createElement('dt')
		dt.textContent = label
		const dd = document.createElement('dd')
		dd.textContent = p[key]
		if (key === 'ratio' && p.tone) dd.className = `energy-map__popup-tone energy-map__popup-tone--${p.tone}`
		row.append(dt, dd)
		list.append(row)
	})
	const link = document.createElement('a')
	link.className = 'energy-map__popup-link'
	link.href = p.href
	link.textContent = 'Открыть карточку аптеки'
	box.append(head, list, link)
	return box
}

export function createEnergyMap(el) {
	const map = L.map(el, { scrollWheelZoom: false, zoomSnap: 0.5 })
	map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>')
	L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
		maxZoom: 18,
		attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
	}).addTo(map)
	map.setView([53.9, 27.56], 11)
	const layer = L.layerGroup().addTo(map)
	let byKeyboard = false
	let openedFrom = null

	const onKeydown = (e) => {
		byKeyboard = (e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('leaflet-marker-icon')
	}
	const onPointer = () => {
		byKeyboard = false
	}
	el.addEventListener('keydown', onKeydown)
	el.addEventListener('pointerdown', onPointer)

	map.on('popupopen', (e) => {
		openedFrom = e.popup._source?.getElement?.() || null
		if (byKeyboard) e.popup.getElement()?.querySelector('.energy-map__popup-link')?.focus()
		byKeyboard = false
	})
	map.on('popupclose', (e) => {
		const popupEl = e.popup.getElement()
		if (popupEl?.contains(document.activeElement) || document.activeElement === document.body) openedFrom?.focus()
		openedFrom = null
	})

	function setPoints(points, fit) {
		map.closePopup()
		layer.clearLayers()
		points.forEach((p) => {
			const marker = L.marker([p.lat, p.lng], {
				icon: L.divIcon({ className: `energy-map__dot energy-map__dot--${p.mapTone}`, iconSize: [18, 18] }),
				title: p.name,
				riseOnHover: true,
			})
			marker.bindPopup(() => popupContent(p), { minWidth: 240, maxWidth: 280, autoPanPadding: [16, 16] })
			marker.on('add', () => marker.getElement()?.setAttribute('aria-label', [p.name, p.brand, p.address, `факт к норме ${p.ratio}`].filter(Boolean).join(', ')))
			layer.addLayer(marker)
		})
		if (fit && points.length) {
			map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), { padding: [32, 32], maxZoom: 14 })
		}
	}

	// стили карты приходят отдельным файлом вместе с модулем — размеры пересчитываются, когда
	// они применились, и при любом изменении ширины блока
	const resize = new ResizeObserver(() => map.invalidateSize())
	resize.observe(el)

	return {
		setPoints,
		// карта была скрыта — размеры пересчитываются при показе
		refresh: () => map.invalidateSize(),
		destroy: () => {
			resize.disconnect()
			el.removeEventListener('keydown', onKeydown)
			el.removeEventListener('pointerdown', onPointer)
			map.remove()
		},
	}
}
