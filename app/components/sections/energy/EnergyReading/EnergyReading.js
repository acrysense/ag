import { announce } from '@/utils/announce'

// Форма «Снятие показаний прибора учёта» (концепт энергопотребления).
// - Расход и текущее показание связаны: ввели одно — второе считается от предыдущего
//   (расход = текущее − предыдущее), под полями — сравнение с лимитом.
// - Проверка при отправке (форма короткая): аптека, прибор, период (с ≤ по), показание или
//   расход, текущее не меньше предыдущего, фото — тип и размер. Ошибка — у поля: красная рамка,
//   текст, aria-invalid и aria-describedby; фокус на первое. При вводе ошибка поля снимается.
// - Отправка: кнопка неактивна и с загрузкой, на форме aria-busy. action="#" — демо (данные
//   никуда не уходят), иначе POST FormData с sessid, ответ JSON { ok, message, errors: { поле: текст } }:
//   ошибки полей — к полям, остальное — над кнопкой. Итог — уведомление и объявление скринридеру.
const TEXT = {
	pharmacy: 'Выберите аптеку',
	meter: 'Выберите прибор учёта',
	period: 'Укажите период',
	periodOrder: 'Дата «с» позже даты «по»',
	value: 'Введите текущее показание или расход',
	number: 'Введите число',
	less: 'Меньше предыдущего показания',
	usage: 'Расход должен быть больше нуля',
	photoType: 'Нужна фотография: JPG, PNG или HEIC',
	photoSize: 'Файл больше 10 МБ',
	invalid: 'Проверьте поля формы',
	failed: 'Не удалось сохранить. Попробуйте ещё раз.',
	saved: 'Показания сохранены',
}
const MAX_PHOTO = 10 * 1024 * 1024
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/heif']

const parse = (v) => {
	const s = String(v ?? '').replace(/\s| /g, '').replace(',', '.')
	if (!s) return null
	return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN
}
const fmt = (n) => n.toLocaleString('ru-RU', { maximumFractionDigits: 1 })

export default function EnergyReading(form) {
	const previous = parse(form.dataset.previous) ?? 0
	const limit = parse(form.dataset.limit)
	const current = form.querySelector('[data-er-current]')
	const usage = form.querySelector('[data-er-usage]')
	// подсказка под «Расходом» (лимит) — на её месте результат расчёта
	const hint = usage.closest('.field')?.querySelector('.field__help')
	const photo = form.querySelector('[data-er-photo]')
	const photoName = form.querySelector('[data-er-photo-name]')
	const formError = form.querySelector('[data-er-form-error]')
	const submit = form.querySelector('[type="submit"]')
	const hintDefault = hint?.textContent || ''
	const photoDefault = photoName?.textContent || ''
	let timer = 0
	let controller = null

	// --- ошибки полей: поле ЛК (.field) или ячейка со списком / периодом / файлом ---
	const holderOf = (el) => el.closest('[data-er-field]') || el.closest('.field')
	const errorOf = (holder) => {
		let err = holder.querySelector('[data-er-error]')
		if (!err) {
			err = holder.querySelector('.field__error')
			if (err && !err.id) err.id = `${holder.querySelector('input,textarea')?.id || 'energy-reading'}-error`
		}
		return err
	}
	const controlsOf = (holder) => holder.querySelectorAll('input:not([type="hidden"]), select, textarea')
	const setError = (el, message) => {
		const holder = holderOf(el)
		const err = errorOf(holder)
		holder.classList.add('is--error')
		if (err) {
			err.textContent = message
			err.hidden = false
			err.setAttribute('aria-hidden', 'false')
		}
		controlsOf(holder).forEach((c) => {
			c.setAttribute('aria-invalid', 'true')
			if (err) c.setAttribute('aria-describedby', err.id)
		})
	}
	const clearError = (el) => {
		const holder = holderOf(el)
		if (!holder || !holder.classList.contains('is--error')) return
		holder.classList.remove('is--error')
		const err = errorOf(holder)
		if (err) {
			if (err.hasAttribute('data-er-error')) err.hidden = true
			err.setAttribute('aria-hidden', 'true')
		}
		controlsOf(holder).forEach((c) => {
			c.removeAttribute('aria-invalid')
			if (err && c.getAttribute('aria-describedby') === err.id) c.removeAttribute('aria-describedby')
		})
	}
	const setFormError = (message) => {
		if (!formError) return
		formError.textContent = message
		formError.hidden = !message
	}

	// --- расход ↔ текущее показание и сравнение с лимитом ---
	const showHint = () => {
		const u = parse(usage.value)
		if (!hint) return
		const over = u != null && !Number.isNaN(u) && limit && u > limit
		hint.classList.toggle('energy-reading__hint--over', Boolean(over))
		if (u == null || Number.isNaN(u) || !limit) {
			hint.textContent = hintDefault
			return
		}
		hint.textContent = over ? `Больше лимита ${fmt(limit)} на ${fmt(u - limit)}` : `В пределах лимита ${fmt(limit)}`
	}
	const onCurrent = () => {
		clearError(current)
		const c = parse(current.value)
		if (c != null && !Number.isNaN(c) && c >= previous) {
			usage.value = fmt(c - previous)
			clearError(usage)
		} else if (c == null) usage.value = ''
		showHint()
	}
	const onUsage = () => {
		clearError(usage)
		const u = parse(usage.value)
		if (u != null && !Number.isNaN(u) && u >= 0) {
			current.value = fmt(previous + u)
			clearError(current)
		} else if (u == null) current.value = ''
		showHint()
	}
	const onPhoto = () => {
		clearError(photo)
		const f = photo.files?.[0]
		photoName.textContent = f ? f.name : photoDefault
	}
	const onChange = (e) => {
		if (e.target === photo) return
		clearError(e.target)
		setFormError('')
	}

	// --- проверка при отправке ---
	const validate = () => {
		const errors = []
		const add = (el, message) => errors.push([el, message])
		const pharmacy = form.elements.pharmacy
		const meter = form.elements.meter
		const from = form.elements.dateFrom
		const to = form.elements.dateTo
		if (pharmacy && !pharmacy.value) add(pharmacy, TEXT.pharmacy)
		if (meter && !meter.value) add(meter, TEXT.meter)
		if (from && to) {
			if (!from.value || !to.value) add(from, TEXT.period)
			else if (from.value > to.value) add(from, TEXT.periodOrder)
		}
		const c = parse(current.value)
		const u = parse(usage.value)
		if (c == null && u == null) add(current, TEXT.value)
		else {
			if (Number.isNaN(c)) add(current, TEXT.number)
			else if (c != null && c < previous) add(current, TEXT.less)
			if (Number.isNaN(u)) add(usage, TEXT.number)
			else if (u != null && u <= 0) add(usage, TEXT.usage)
		}
		const f = photo?.files?.[0]
		if (f) {
			if (f.type && !PHOTO_TYPES.includes(f.type)) add(photo, TEXT.photoType)
			else if (f.size > MAX_PHOTO) add(photo, TEXT.photoSize)
		}
		errors.forEach(([el, message]) => setError(el, message))
		return errors
	}

	const setBusy = (busy) => {
		form.setAttribute('aria-busy', String(busy))
		if (submit) {
			submit.disabled = busy
			submit.classList.toggle('is-loading', busy)
		}
	}
	const done = (message) => {
		setBusy(false)
		window.toast?.success(message)
		announce(message)
	}

	const onSubmit = async (e) => {
		e.preventDefault()
		if (form.getAttribute('aria-busy') === 'true') return
		setFormError('')
		const errors = validate()
		if (errors.length) {
			const first = holderOf(errors[0][0])
			;(first.querySelector('input:not([type="hidden"]):not([readonly]), select, textarea, button') || errors[0][0]).focus()
			announce(TEXT.invalid)
			return
		}
		setBusy(true)
		const action = form.getAttribute('action') || '#'
		if (action === '#') {
			// демо: данных на сервер нет
			timer = setTimeout(() => done(`${TEXT.saved} (демо: данные никуда не отправлены)`), 700)
			return
		}
		controller = new AbortController()
		try {
			const res = await fetch(action, { method: 'POST', body: new FormData(form), credentials: 'same-origin', signal: controller.signal, headers: { Accept: 'application/json' } })
			const data = await res.json().catch(() => ({}))
			if (!form.isConnected) return
			if (res.ok && data.ok !== false) {
				done(data.message || TEXT.saved)
				return
			}
			setBusy(false)
			const fieldErrors = data.errors || {}
			Object.entries(fieldErrors).forEach(([name, message]) => {
				const el = form.elements[name]
				if (el) setError(el.length && !el.tagName ? el[0] : el, message)
			})
			const rest = data.message || (Object.keys(fieldErrors).length ? TEXT.invalid : TEXT.failed)
			setFormError(rest)
			announce(rest)
		} catch (err) {
			if (err.name === 'AbortError' || !form.isConnected) return
			setBusy(false)
			setFormError(TEXT.failed)
			announce(TEXT.failed)
		} finally {
			controller = null
		}
	}

	current.addEventListener('input', onCurrent)
	usage.addEventListener('input', onUsage)
	photo?.addEventListener('change', onPhoto)
	form.addEventListener('change', onChange)
	form.addEventListener('submit', onSubmit)

	return () => {
		clearTimeout(timer)
		controller?.abort()
		current.removeEventListener('input', onCurrent)
		usage.removeEventListener('input', onUsage)
		photo?.removeEventListener('change', onPhoto)
		form.removeEventListener('change', onChange)
		form.removeEventListener('submit', onSubmit)
	}
}
