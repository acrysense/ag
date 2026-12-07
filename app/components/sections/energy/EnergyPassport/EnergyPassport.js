import { announce } from '@/utils/announce'

// Паспорт аптеки (концепт энергопотребления): просмотр, правка через окна.
// - «Изменить» у карточек «Аптека» и «Прибор учёта» — окно с полями; после сохранения значения
//   переписываются в список «подпись — значение».
// - Строка оборудования: «Изменить» — окно с полями строки (значения из data-атрибутов строки),
//   «Добавить» — то же окно пустое, новая строка — из <template>. «кВт·ч в сутки» = мощность ×
//   кол-во × часы; внизу — итог за сутки и за месяц (30 дней) по оборудованию в работе.
// - «Заменить» — дата, мощность, что поставили, комментарий; запись идёт в историю строки
//   (data-history), новое название и мощность — в строку. «Вывести» — дата и причина, строка
//   уходит в выведенное. «Удалить» — администратор, после подтверждения; новая строка — сразу.
// - Окна — свои формы: проверка при отправке, ошибка у поля (красная рамка, текст, aria-invalid,
//   aria-describedby), фокус на первое. Отправка: кнопка неактивна и с загрузкой, aria-busy.
//   action="#" — демо: правки только на странице. Иначе POST, ответ { ok, message, errors }.
// - Правки в окне помечают форму data-form-dirty: Modal перед закрытием спрашивает
//   «Закрыть без сохранения?» и сбрасывает форму к сохранённым значениям.
const TEXT = {
	required: 'Заполните поле',
	number: 'Введите число больше нуля',
	integer: 'Введите целое число',
	hours: 'От 0 до 24 часов',
	date: 'Укажите дату',
	invalid: 'Проверьте поля формы',
	failed: 'Не удалось сохранить. Попробуйте ещё раз.',
	saved: 'Сохранено',
	added: 'Оборудование добавлено',
	removed: 'Строка удалена',
	replaced: 'Замена записана',
	off: 'Оборудование выведено из работы',
	demo: ' (демо: данные никуда не отправлены)',
}
const DAYS = 30

const parse = (v) => {
	const s = String(v ?? '').replace(/\s| /g, '').replace(',', '.')
	if (!s) return null
	return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN
}
const fmt = (n, digits = 2) => n.toLocaleString('ru-RU', { maximumFractionDigits: digits })
const dateText = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('.') : iso)
const monthText = (iso) => (/^\d{4}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso)
const total = (p, q, h) => ([p, q, h].every((n) => typeof n === 'number' && !Number.isNaN(n)) ? p * q * h : null)

export default function EnergyPassport(root) {
	const $ = (s) => root.querySelector(s)
	const list = $('[data-equip-list]')
	const empty = $('[data-equip-empty]')
	const offList = $('[data-equip-off-list]')
	const offEmpty = $('[data-equip-off-empty]')
	const template = $('[data-equip-template]')
	const daySum = $('[data-equip-day]')
	const monthSum = $('[data-equip-month]')
	const countTotal = $('[data-equip-count-total]')
	const countOff = $('[data-equip-count-off]')
	const addBtn = $('[data-equip-add]')
	const dialogs = {
		equipment: $('#equip-edit'),
		replace: $('#equip-replace'),
		off: $('#equip-off'),
		delete: $('#equip-delete'),
	}
	const formOf = (dialog) => dialog?.querySelector('[data-passport-form]')
	const isAdmin = root.hasAttribute('data-passport-admin')
	let current = null // строка, для которой открыто окно
	let focusAfter = null // куда вернуть фокус, если строка ушла из списка
	let newId = 0
	const timers = new Set()
	const controllers = new Set()

	// --- ошибки полей (.field ЛК) ---
	const errorOf = (field) => {
		const err = field.querySelector('.field__error')
		if (err && !err.id) err.id = `${field.querySelector('input,textarea')?.id || 'passport'}-error`
		return err
	}
	const setError = (input, message) => {
		const field = input.closest('.field')
		if (!field) return
		const err = errorOf(field)
		field.classList.add('is--error')
		if (err) {
			err.textContent = message
			err.setAttribute('aria-hidden', 'false')
			input.setAttribute('aria-describedby', err.id)
		}
		input.setAttribute('aria-invalid', 'true')
	}
	const clearError = (input) => {
		const field = input.closest('.field')
		if (!field?.classList.contains('is--error')) return
		field.classList.remove('is--error')
		const err = errorOf(field)
		err?.setAttribute('aria-hidden', 'true')
		input.removeAttribute('aria-invalid')
		if (err && input.getAttribute('aria-describedby') === err.id) input.removeAttribute('aria-describedby')
	}
	const ruleError = (input) => {
		const rules = (input.dataset.passportRule || '').split(' ')
		const v = input.value.trim()
		if (!v) return rules.includes('required') ? TEXT.required : rules.includes('date') ? TEXT.date : ''
		if (rules.some((r) => ['number', 'integer', 'hours'].includes(r))) {
			const n = parse(v)
			if (Number.isNaN(n) || n <= 0) return TEXT.number
			if (rules.includes('integer') && !Number.isInteger(n)) return TEXT.integer
			if (rules.includes('hours') && n > 24) return TEXT.hours
		}
		return ''
	}
	const formError = (form, message) => {
		const el = form.querySelector('[data-passport-form-error]')
		if (!el) return
		el.textContent = message || ''
		el.hidden = !message
	}
	const resetForm = (form) => {
		form.querySelectorAll('input, textarea').forEach(clearError)
		formError(form, '')
		form.removeAttribute('data-form-dirty')
	}
	// значения, к которым вернёт сброс формы (Отмена → «Закрыть без сохранения»)
	const keepValues = (form) => {
		form.querySelectorAll('input:not([type="hidden"]), textarea').forEach((el) => (el.defaultValue = el.value))
		form.querySelectorAll('option').forEach((o) => (o.defaultSelected = o.selected))
		form.removeAttribute('data-form-dirty')
	}

	// --- строки и итоги ---
	const rows = () => [...list.querySelectorAll('[data-equip-row]')]
	const rowData = (row) => ({ name: row.dataset.name || '', power: row.dataset.power || '', qty: row.dataset.qty || '', hours: row.dataset.hours || '', note: row.dataset.note || '' })
	const historyOf = (row) => {
		try {
			return JSON.parse(row.dataset.history || '[]')
		} catch {
			return []
		}
	}
	function recalc() {
		let day = 0
		rows().forEach((row, i) => {
			const d = rowData(row)
			const t = total(parse(d.power), parse(d.qty), parse(d.hours))
			const out = row.querySelector('[data-equip-total]')
			if (out) out.textContent = t == null ? '—' : fmt(t)
			if (t) day += t
			const num = row.querySelector('[data-equip-num]')
			if (num) num.textContent = String(i + 1)
			// у кнопок строки — название оборудования в доступном имени
			const name = d.name || 'новая строка'
			row.querySelector('[data-equip-edit]')?.setAttribute('aria-label', `Изменить: ${name}`)
			row.querySelector('[data-equip-replace]')?.setAttribute('aria-label', `Заменить: ${name}`)
			row.querySelector('[data-equip-off]')?.setAttribute('aria-label', `Вывести из работы: ${name}`)
			row.querySelector('[data-equip-delete]')?.setAttribute('aria-label', `Удалить: ${name}`)
		})
		offList.querySelectorAll('[data-equip-off-row]').forEach((row) => {
			row.querySelector('[data-equip-delete]')?.setAttribute('aria-label', `Удалить: ${row.dataset.name || ''}`)
		})
		daySum.textContent = fmt(day, 1)
		monthSum.textContent = fmt(Math.round(day * DAYS), 0)
		const count = rows().length
		const offCount = offList.querySelectorAll('[data-equip-off-row]').length
		if (countTotal) countTotal.textContent = String(count)
		if (countOff) countOff.textContent = String(offCount)
		empty.hidden = count > 0
		offEmpty.hidden = offCount > 0
	}
	function writeRow(row, d) {
		Object.entries(d).forEach(([k, v]) => (row.dataset[k] = v))
		row.querySelectorAll('[data-equip-text]').forEach((el) => {
			const v = d[el.dataset.equipText] ?? ''
			el.textContent = v
			if (el.dataset.equipText === 'note') el.hidden = !v
		})
	}
	function newRow() {
		newId += 1
		const tmp = document.createElement('template')
		tmp.innerHTML = template.innerHTML.replaceAll('__new__', `new-${newId}`).trim()
		return tmp.content.firstElementChild
	}
	// после ухода строки: фокус на соседнюю строку, иначе на «Добавить»
	const neighbourOf = (row) => (row.nextElementSibling || row.previousElementSibling)?.querySelector('button') || addBtn

	// --- окна ---
	const openDialog = (dialog) => dialog?.dispatchEvent(new CustomEvent('modal:open'))
	const closeDialog = (dialog) => dialog?.dispatchEvent(new CustomEvent('modal:close'))

	function openEdit(row) {
		current = row
		const dialog = dialogs.equipment
		const form = formOf(dialog)
		resetForm(form)
		const d = row ? rowData(row) : { name: '', power: '', qty: '1', hours: '', note: '' }
		;['name', 'power', 'qty', 'hours', 'note'].forEach((k) => (form.elements[k].value = d[k]))
		form.elements.id.value = row && !row.hasAttribute('data-equip-new') ? row.dataset.equipId : ''
		keepValues(form)
		dialog.querySelector('.modal__title').textContent = row ? 'Изменить оборудование' : 'Новое оборудование'
		form.querySelector('[data-equip-edit-submit] .btn__text').textContent = row ? 'Сохранить' : 'Добавить'
		formTotal(form)
		openDialog(dialog)
	}
	function formTotal(form) {
		const out = form.querySelector('[data-equip-form-total]')
		const t = total(parse(form.elements.power.value), parse(form.elements.qty.value), parse(form.elements.hours.value))
		if (out) out.textContent = t == null ? '—' : fmt(t)
	}
	function openReplace(row) {
		current = row
		const form = formOf(dialogs.replace)
		form.reset()
		resetForm(form)
		const d = rowData(row)
		form.elements.id.value = row.dataset.equipId
		form.querySelector('[data-equip-modal-name]').textContent = d.name
		form.elements.name.value = d.name
		form.elements.power.value = d.power
		keepValues(form)
		const history = historyOf(row)
		form.querySelector('[data-equip-history-list]').replaceChildren(
			...history.map((h) => {
				const li = document.createElement('li')
				li.className = 'energy-passport-modal__item'
				const date = document.createElement('span')
				date.className = 'energy-passport-modal__date'
				date.textContent = h.dateText || dateText(h.date)
				const what = document.createElement('span')
				what.textContent = `${h.name}${h.power ? `, ${h.power} кВт` : ''}`
				li.append(date, what)
				if (h.comment) {
					const comment = document.createElement('span')
					comment.className = 'energy-passport-modal__comment'
					comment.textContent = h.comment
					li.append(comment)
				}
				return li
			})
		)
		form.querySelector('[data-equip-history-empty]').hidden = history.length > 0
		openDialog(dialogs.replace)
	}
	function openSimple(dialog, row) {
		current = row
		const form = formOf(dialog)
		form.reset()
		resetForm(form)
		form.elements.id.value = row.dataset.equipId
		form.querySelector('[data-equip-modal-name]')?.replaceChildren(row.dataset.name || '')
		keepValues(form)
		openDialog(dialog)
	}

	// --- что меняется на странице после сохранения ---
	const apply = {
		basics: (form) => applyFacts(form),
		meter: (form) => applyFacts(form),
		equipment: (form) => {
			const d = Object.fromEntries(['name', 'power', 'qty', 'hours', 'note'].map((k) => [k, form.elements[k].value.trim()]))
			let row = current
			if (!row) {
				row = newRow()
				list.append(row)
				focusAfter = row.querySelector('[data-equip-edit]')
			}
			writeRow(row, d)
			return row === current ? TEXT.saved : TEXT.added
		},
		replace: (form) => {
			const f = form.elements
			const entry = { date: f.date.value, dateText: dateText(f.date.value), name: f.name.value.trim() || current.dataset.name, power: f.power.value.trim(), comment: f.comment.value.trim() }
			const history = [entry, ...historyOf(current)].sort((a, b) => (a.date < b.date ? 1 : -1))
			current.dataset.history = JSON.stringify(history)
			writeRow(current, { ...rowData(current), name: entry.name, power: entry.power || current.dataset.power })
			const count = current.querySelector('[data-equip-count]')
			if (count) {
				count.textContent = String(history.length)
				count.hidden = false
			}
			return TEXT.replaced
		},
		off: (form) => {
			const row = current
			const d = rowData(row)
			const reason = form.elements.reason.value.trim()
			const replacements = historyOf(row).length
			const li = document.createElement('li')
			li.className = 'energy-equip__off'
			li.setAttribute('data-equip-off-row', '')
			li.dataset.equipId = row.dataset.equipId
			li.dataset.name = d.name
			const main = document.createElement('div')
			main.className = 'energy-equip__off-main'
			const line = (cls, text) => {
				const span = document.createElement('span')
				span.className = cls
				span.textContent = text
				main.append(span)
			}
			line('energy-equip__off-name', d.name)
			line('energy-equip__off-meta', `${d.power || '—'} кВт × ${d.qty || '—'} шт. × ${d.hours || '—'} ч · в работе до ${monthText(form.elements.date.value)}`)
			if (reason || replacements) line('energy-equip__off-meta', [reason, replacements ? `замен: ${replacements}` : ''].filter(Boolean).join(' · '))
			li.append(main)
			if (isAdmin) {
				const del = document.createElement('button')
				del.type = 'button'
				del.className = 'energy-equip__action energy-equip__action--danger'
				del.setAttribute('data-equip-delete', '')
				del.textContent = 'Удалить'
				li.append(del)
			}
			focusAfter = neighbourOf(row)
			row.remove()
			offList.prepend(li)
			return TEXT.off
		},
		delete: () => {
			focusAfter = current.matches('[data-equip-row]') ? neighbourOf(current) : addBtn
			current.remove()
			return TEXT.removed
		},
	}
	function applyFacts(form) {
		form.querySelectorAll('input:not([type="hidden"]), select').forEach((el) => {
			const dd = root.querySelector(`[data-passport-fact="${CSS.escape(el.name)}"]`)
			if (!dd) return
			const value = el.tagName === 'SELECT' ? el.selectedOptions[0]?.textContent.trim() || '' : el.value.trim()
			dd.textContent = value ? value + (dd.dataset.suffix || '') : '—'
		})
		return TEXT.saved
	}

	// --- отправка окна ---
	const setBusy = (form, busy) => {
		form.setAttribute('aria-busy', String(busy))
		const submit = form.querySelector('[type="submit"]')
		if (submit) {
			submit.disabled = busy
			submit.classList.toggle('is-loading', busy)
		}
	}
	function finish(form, dialog) {
		const message = apply[form.dataset.passportForm](form)
		keepValues(form)
		setBusy(form, false)
		recalc()
		current = null
		closeDialog(dialog)
		const demo = (form.getAttribute('action') || '#') === '#' ? TEXT.demo : ''
		window.toast?.success(message + demo)
		announce(message)
	}
	const onSubmit = async (e) => {
		const form = e.target.closest('[data-passport-form]')
		if (!form) return
		e.preventDefault()
		if (form.getAttribute('aria-busy') === 'true') return
		const dialog = form.closest('dialog')
		formError(form, '')
		const bad = [...form.querySelectorAll('[data-passport-rule]')].filter((input) => {
			const message = ruleError(input)
			if (message) setError(input, message)
			else clearError(input)
			return message
		})
		if (bad.length) {
			bad[0].focus()
			announce(TEXT.invalid)
			return
		}
		// новая строка без записи на сервере — удаляется сразу
		if (form.dataset.passportForm === 'delete' && current?.hasAttribute('data-equip-new')) {
			finish(form, dialog)
			return
		}
		setBusy(form, true)
		const action = form.getAttribute('action') || '#'
		if (action === '#') {
			const t = setTimeout(() => {
				timers.delete(t)
				if (root.isConnected) finish(form, dialog)
			}, 500)
			timers.add(t)
			return
		}
		const controller = new AbortController()
		controllers.add(controller)
		try {
			const res = await fetch(action, { method: 'POST', body: new FormData(form), credentials: 'same-origin', signal: controller.signal, headers: { Accept: 'application/json' } })
			const data = await res.json().catch(() => ({}))
			if (!root.isConnected) return
			if (res.ok && data.ok !== false) {
				finish(form, dialog)
				return
			}
			setBusy(form, false)
			const fieldErrors = data.errors || {}
			Object.entries(fieldErrors).forEach(([name, message]) => {
				const el = form.elements[name]
				if (el && !el.length) setError(el, message)
			})
			const rest = data.message || (Object.keys(fieldErrors).length ? TEXT.invalid : TEXT.failed)
			formError(form, rest)
			announce(rest)
		} catch (err) {
			if (err.name === 'AbortError' || !root.isConnected) return
			setBusy(form, false)
			formError(form, TEXT.failed)
			announce(TEXT.failed)
		} finally {
			controllers.delete(controller)
		}
	}

	// --- события ---
	const onClick = (e) => {
		const opener = e.target.closest('[data-passport-open]')
		if (opener) {
			const dialog = root.querySelector(`#${CSS.escape(opener.dataset.passportOpen)}`)
			const form = formOf(dialog)
			if (form) {
				form.reset()
				resetForm(form)
			}
			openDialog(dialog)
			return
		}
		if (e.target.closest('[data-equip-add]')) {
			openEdit(null)
			return
		}
		const row = e.target.closest('[data-equip-row], [data-equip-off-row]')
		if (!row || e.target.closest('dialog')) return
		if (e.target.closest('[data-equip-edit]')) openEdit(row)
		else if (e.target.closest('[data-equip-replace]')) openReplace(row)
		else if (e.target.closest('[data-equip-off]')) openSimple(dialogs.off, row)
		else if (e.target.closest('[data-equip-delete]')) {
			if (row.hasAttribute('data-equip-new')) {
				current = row
				const target = neighbourOf(row)
				apply.delete()
				recalc()
				current = null
				focusAfter = null
				target?.focus()
				announce(TEXT.removed)
			} else if (isAdmin && dialogs.delete) openSimple(dialogs.delete, row)
		}
	}
	const onInput = (e) => {
		const form = e.target.closest('[data-passport-form]')
		if (!form) return
		form.setAttribute('data-form-dirty', '')
		if (e.target.closest('.field.is--error')) clearError(e.target)
		formError(form, '')
		if (form.dataset.passportForm === 'equipment') formTotal(form)
	}
	// строка ушла из списка — нативный возврат фокуса некуда, ставим на соседнюю
	const onDialogClosed = () => {
		if (focusAfter?.isConnected) focusAfter.focus()
		focusAfter = null
	}

	recalc()
	root.addEventListener('click', onClick)
	root.addEventListener('input', onInput)
	root.addEventListener('change', onInput)
	root.addEventListener('submit', onSubmit)
	// modal:closed не всплывает — слушаем каждое окно
	const allDialogs = [...root.querySelectorAll('dialog')]
	allDialogs.forEach((d) => d.addEventListener('modal:closed', onDialogClosed))

	return () => {
		timers.forEach(clearTimeout)
		controllers.forEach((c) => c.abort())
		root.removeEventListener('click', onClick)
		root.removeEventListener('input', onInput)
		root.removeEventListener('change', onInput)
		root.removeEventListener('submit', onSubmit)
		allDialogs.forEach((d) => d.removeEventListener('modal:closed', onDialogClosed))
	}
}
