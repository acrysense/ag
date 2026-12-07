import ApexCharts from 'apexcharts'

// Palette pulled from _vars.scss so charts stay in the project's stylistics
const C = {
	green: '#169E23',
	blue: '#0081FF',
	yellow: '#FFC107',
	red: '#BC4141',
	grey: '#737F8C',
	border: '#E1E1E1',
	black: '#0F1A24',
	white: '#FFFFFF',
	// "yellow" палитры сайта (у графиков ЛК свой жёлтый — оценки)
	gold: '#C9A84C',
}
// цвета в конфиге — имена из палитры выше («blue», «gold») или готовые значения
const colorsOf = (list, fallback) => (list || fallback).map((c) => C[c] || c)
const CAT_COLORS = [C.green, C.blue, C.yellow, C.red]

function readConfig(root) {
	const el = root.querySelector('[data-chart-config]')
	if (!el) return {}
	try {
		return JSON.parse(el.textContent)
	} catch {
		return {}
	}
}

// ring / category donut — center stays hollow (filled by an HTML overlay so the
// "Сотрудники / 22" label matches the design exactly)
function donutOptions(cfg) {
	return {
		chart: { type: 'donut', fontFamily: 'inherit', height: cfg.height || 240, animations: { speed: 500 } },
		series: cfg.series || [],
		labels: cfg.labels || [],
		colors: colorsOf(cfg.colors, CAT_COLORS),
		stroke: { width: 3, colors: [C.white] },
		dataLabels: { enabled: false },
		legend: { show: false },
		plotOptions: { pie: { donut: { size: '74%', labels: { show: false } }, expandOnClick: false } },
		states: { hover: { filter: { type: 'darken', value: 0.92 } } },
		// cfg.unit — значения в единицах (кВт·ч), иначе в процентах
		tooltip: {
			enabled: true,
			y: { formatter: (v) => (cfg.unit ? `${Number(v).toLocaleString('ru-RU')} ${cfg.unit}` : `${v}%`) },
		},
	}
}

// smooth single-series line with a light grid and percentage y-axis
function lineOptions(cfg) {
	return {
		chart: { type: 'line', fontFamily: 'inherit', height: cfg.height || 230, toolbar: { show: false }, zoom: { enabled: false }, parentHeightOffset: 0 },
		series: [{ name: cfg.name || '', data: (cfg.categories || []).map((c, i) => ({ x: c, y: (cfg.data || [])[i] })) }],
		colors: cfg.colors || [C.blue],
		stroke: { curve: 'smooth', width: 2.5, lineCap: 'round' },
		markers: { size: 5, colors: [cfg.colors?.[0] || C.blue], strokeColors: C.white, strokeWidth: 2, hover: { size: 6 } },
		dataLabels: { enabled: false },
		// full grid frame — vertical + horizontal lines close the plot on all sides
		// (matches the mockup; default only draws the horizontal y-lines)
		grid: {
			borderColor: C.border,
			strokeDashArray: 0,
			xaxis: { lines: { show: true } },
			yaxis: { lines: { show: true } },
			// left/right insets trimmed so the plot fills the panel (the y-axis
			// labels are pulled to the edge with yaxis.labels.offsetX below)
			padding: { left: -10, right: -12, top: 0 },
		},
		xaxis: {
			categories: cfg.categories || [],
			// labels sit in the middle of each grid cell, not on the vertical lines
			tickPlacement: 'between',
			axisBorder: { show: false },
			axisTicks: { show: false },
			labels: { style: { colors: C.grey, fontSize: '12px', cssClass: 'chart__axis-label' } },
			tooltip: { enabled: false },
		},
		yaxis: {
			min: cfg.min ?? 50,
			max: cfg.max ?? 80,
			tickAmount: cfg.tickAmount ?? 3,
			labels: { offsetX: -14, formatter: (v) => `${Math.round(v)}%`, style: { colors: C.grey, fontSize: '12px', cssClass: 'chart__axis-label' } },
		},
		tooltip: { y: { formatter: (v) => `${v}%` } },
	}
}

// grouped columns — several series side by side per category (e.g. «Норма» / «Факт» by
// month); values are absolute numbers, y-axis and tooltip get thousands separators and
// cfg.unit («кВт·ч»). Legend sits above the plot, left-aligned like the panel title; it is a
// caption only (no click-to-hide), since the plot has no keyboard navigation.
const fmtNumber = (v) => Math.round(v).toLocaleString('ru-RU')

function barOptions(cfg) {
	const unit = cfg.unit ? ` ${cfg.unit}` : ''
	return {
		chart: { type: 'bar', fontFamily: 'inherit', height: cfg.height || 300, toolbar: { show: false }, zoom: { enabled: false }, parentHeightOffset: 0 },
		series: cfg.series || [],
		colors: cfg.colors || [C.grey, C.blue],
		plotOptions: { bar: { columnWidth: cfg.columnWidth || '55%', borderRadius: 4, borderRadiusApplication: 'end' } },
		dataLabels: { enabled: false },
		stroke: { show: true, width: 2, colors: ['transparent'] },
		grid: { borderColor: C.border, strokeDashArray: 0, padding: { left: 0, right: 0, top: 0 } },
		legend: { position: 'top', horizontalAlign: 'left', fontSize: '14px', markers: { size: 6, shape: 'circle' }, itemMargin: { horizontal: 12, vertical: 0 }, labels: { colors: C.black }, onItemClick: { toggleDataSeries: false }, onItemHover: { highlightDataSeries: false } },
		xaxis: {
			categories: cfg.categories || [],
			axisBorder: { show: false },
			axisTicks: { show: false },
			labels: { style: { colors: C.grey, fontSize: '12px', cssClass: 'chart__axis-label' } },
			tooltip: { enabled: false },
		},
		yaxis: {
			min: 0,
			// top of the scale = ticks × a round step (1 / 2 / 2.5 / 3 / 5 × 10ⁿ) that covers the max,
			// so the labels read 0 · 25 000 · 50 000… (ApexCharts alone doubles the range)
			max: (m) => {
				const ticks = cfg.tickAmount ?? 4
				const raw = (m || 1) / ticks
				const mag = 10 ** Math.floor(Math.log10(raw))
				const step = [1, 2, 2.5, 3, 5, 10].map((k) => k * mag).find((s) => s >= raw)
				return step * ticks
			},
			tickAmount: cfg.tickAmount ?? 4,
			labels: { formatter: fmtNumber, style: { colors: C.grey, fontSize: '12px', cssClass: 'chart__axis-label' } },
		},
		tooltip: { shared: true, intersect: false, y: { formatter: (v) => `${fmtNumber(v)}${unit}` } },
		// hovering a month only shows the light column band + tooltip: darkening the bars made
		// them flicker when the pointer runs across the chart
		states: { hover: { filter: { type: 'none' } }, active: { filter: { type: 'none' } } },
	}
}

const BUILDERS = { donut: donutOptions, line: lineOptions, bar: barOptions }

export default function Chart(root) {
	// узел успели убрать (страница пересоздала график, пока грузился модуль) — рисовать некуда
	if (root.__chartBound || !root.isConnected) return
	const build = BUILDERS[root.dataset.chart]
	if (!build) return
	root.__chartBound = true

	const target = root.querySelector('[data-chart-canvas]') || root
	const options = build(readConfig(root))
	// ApexCharts 5 makes the whole SVG a tab stop for arrow-key navigation; a mouse click then
	// counts as :focus-visible and the browser draws its focus frame around the chart. The
	// numbers are on the page in text (tiles, tables), so keyboard navigation of the plot is
	// off; the chart's aria description and the legend buttons stay.
	options.chart = { ...options.chart, accessibility: { keyboard: { enabled: false } } }
	const chart = new ApexCharts(target, options)
	chart.render()

	return () => {
		chart.destroy()
		delete root.__chartBound
	}
}
