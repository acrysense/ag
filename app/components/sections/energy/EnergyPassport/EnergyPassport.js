import { announce } from '@/utils/announce'

// Паспорт аптеки (концепт энергопотребления).
// - «Всего, кВт·ч в сутки» по строке = мощность × кол-во × часы; внизу — итог за сутки и за месяц
//   (30 дней) по оборудованию в работе: из него выходит норма.
// - «Добавить оборудование» — новая строка из <template>, фокус на название; у новой строки
//   «Удалить» убирает её сразу.
// - «Заменить» — окно: дата, мощность, что поставили, комментарий и история замен строки. Запись
//   добавляется в историю (скрытое поле history, JSON), новое название и мощность — в строку.
// - «Вывести» — окно: дата и причина; строка уходит в «Выведенное оборудование» (история остаётся).
// - «Удалить» у сохранённой строки — только администратор, после подтверждения в окне.
// - Проверка: поле — при уходе из него, вся форма — при отправке (форма длинная). Ошибка — у поля:
//   красная рамка, текст, aria-invalid и aria-describedby; фокус на первое.
// - Отправка: кнопка неактивна и с загрузкой, на форме aria-busy; action="#" — демо.
const TEXT = {
	required: 'Заполните поле',
	number: 'Введите число больше нуля',
	integer: 'Введите целое число',
	hours: 'От 0 до 24 часов',
	date: 'Укажите дату',
	invalid: 'Проверьте поля формы',
	failed: 'Не удалось сохранить. Попробуйте ещё раз.',
	saved: 'Паспорт сохранён',
	added: 'Строка добавлена',
	removed: 'Строка удалена',
	replaced: 'Замена записана',
	off: 'Оборудование выведено из работы',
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

export default function EnergyPassport(form) {
	const section = form.closest('.energy-passport') || document
	const list = form.querySelector('[data-equip-list]')
	const empty = form.querySelector('[data-equip-empty]')
	const offList = form.querySelector('[data-equip-off-list]')
	const offEmpty = form.querySelector('[data-equip-off-empty]')
	const template = form.querySelector('[data-equip-template]')
	const daySum = form.querySelector('[data-equip-day]')
	const monthSum = form.querySelector('[data-equip-month]')
	const formError = form.querySelector('[data-passport-form-error]')
	const submit = form.querySelector('[type="submit"]')
	const addBtn = form.querySelector('[data-equip-add]')
	const replaceDialog = section.querySelector('#equip-replace')
	const replaceForm = replaceDialog?.querySelector('[data-equip-replace-form]')
	const offDialog = section.querySelector('#equip-off')
	const offForm = offDialog?.querySelector('[data-equip-off-form]')
	const deleteDialog = section.querySelector('#equip-delete')
	const isAdmin = Boolean(deleteDialog)
	let current = null // строка, для которой открыто окно
	let focusAfter = null // куда вернуть фокус, если строка ушла из списка
	let newId = 0
	let timer = 0
	let controller = null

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
		}
		input.setAttribute('aria-invalid', 'true')
		if (err) input.setAttribute('aria-describedby', err.id)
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

	// правило поля: строки оборудования (data-equip-field), площадь и лимит (data-passport-number)
	const ruleError = (input) => {
		const kind = input.dataset.equipField
		const v = input.value.trim()
		if (kind === 'name') return v ? '' : TEXT.required
		if (kind || input.hasAttribute('data-passport-number')) {
			if (!v) return kind || input.hasAttribute('data-passport-required') ? TEXT.required : ''
			const n = parse(v)
			if (Number.isNaN(n) || n <= 0) return TEXT.number
			if (kind === 'qty' && !Number.isInteger(n)) return TEXT.integer
			if (kind === 'hours' && n > 24) return TEXT.hours
		}
		return ''
	}
	const checkInput = (input) => {
		const message = ruleError(input)
		if (message) setError(input, message)
		else clearError(input)
		return message
	}

	// --- расчёт ---
	const rows = () => [...list.querySelectorAll('[data-equip-row]')]
	const valueOf = (row, key) => parse(row.querySelector(`[data-equip-field="${key}"]`)?.value)
	const rowTotal = (row) => {
		const [p, q, h] = ['power', 'qty', 'hours'].map((k) => valueOf(row, k))
		return [p, q, h].every((n) => typeof n === 'number' && !Number.isNaN(n)) ? p * q * h : null
	}
	const nameOf = (row) => row.querySelector('[data-equip-field="name"]')?.value.trim() || 'Новая строка'
	function recalc() {
		let day = 0
		rows().forEach((row, i) => {
			const total = rowTotal(row)
			const out = row.querySelector('[data-equip-total]')
			if (out) out.textContent = total == null ? '—' : fmt(total)
			if (total) day += total
			const num = row.querySelector('[data-equip-num]')
			if (num) num.textContent = String(i + 1)
			// у кнопок строки — название оборудования в доступном имени
			const name = nameOf(row)
			row.querySelector('[data-equip-replace]')?.setAttribute('aria-label', `Заменить: ${name}`)
			row.querySelector('[data-equip-off]')?.setAttribute('aria-label', `Вывести из работы: ${name}`)
			row.querySelector('[data-equip-delete]')?.setAttribute('aria-label', `Удалить: ${name}`)
		})
		daySum.textContent = fmt(day, 1)
		monthSum.textContent = fmt(Math.round(day * DAYS), 0)
		empty.hidden = rows().length > 0
		offEmpty.hidden = offList.children.length > 0
		offList.querySelectorAll('[data-equip-delete]').forEach((btn) => {
			btn.setAttribute('aria-label', `Удалить: ${btn.closest('[data-equip-off-row]')?.querySelector('[data-equip-off-name]')?.textContent || ''}`)
		})
	}

	// --- строки ---
	function addRow() {
		newId += 1
		const html = template.innerHTML.replaceAll('__new__', `new-${newId}`)
		const tmp = document.createElement('template')
		tmp.innerHTML = html.trim()
		const row = tmp.content.firstElementChild
		list.append(row)
		recalc()
		row.querySelector('[data-equip-field="name"]')?.focus()
		announce(TEXT.added)
	}
	// после ухода строки: фокус на соседнюю строку, иначе на «Добавить»
	function neighbourOf(row) {
		const next = row.nextElementSibling || row.previousElementSibling
		return next?.querySelector('input:not([type="hidden"]), button') || addBtn
	}
	function removeRow(row) {
		const target = row.matches('[data-equip-row]') ? neighbourOf(row) : addBtn
		row.remove()
		recalc()
		announce(TEXT.removed)
		return target
	}

	const historyOf = (row) => {
		try {
			return JSON.parse(row.querySelector('[data-equip-history]')?.value || '[]')
		} catch {
			return []
		}
	}

	// --- окна ---
	const openDialog = (dialog) => dialog?.dispatchEvent(new CustomEvent('modal:open'))
	const closeDialog = (dialog) => dialog?.dispatchEvent(new CustomEvent('modal:close'))
	const resetModal = (modalForm) => {
		modalForm.reset()
		modalForm.querySelectorAll('input, textarea').forEach(clearError)
	}

	function openReplace(row) {
		current = row
		resetModal(replaceForm)
		replaceForm.querySelector('[data-equip-modal-name]').textContent = nameOf(row)
		replaceForm.elements.name.value = nameOf(row)
		replaceForm.elements.power.value = row.querySelector('[data-equip-field="power"]')?.value || ''
		const history = historyOf(row)
		const ol = replaceForm.querySelector('[data-equip-history-list]')
		ol.replaceChildren(
			...history.map((h) => {
				const li = document.createElement('li')
				li.className = 'energy-equip-modal__item'
				const date = document.createElement('span')
				date.className = 'energy-equip-modal__date'
				date.textContent = h.dateText || dateText(h.date)
				const what = document.createElement('span')
				what.textContent = `${h.name}${h.power ? `, ${h.power} кВт` : ''}`
				li.append(date, what)
				if (h.comment) {
					const comment = document.createElement('span')
					comment.className = 'energy-equip-modal__comment'
					comment.textContent = h.comment
					li.append(comment)
				}
				return li
			})
		)
		replaceForm.querySelector('[data-equip-history-empty]').hidden = history.length > 0
		openDialog(replaceDialog)
	}
	function openOff(row) {
		current = row
		resetModal(offForm)
		offForm.querySelector('[data-equip-modal-name]').textContent = nameOf(row)
		openDialog(offDialog)
	}
	function openDelete(row) {
		current = row
		openDialog(deleteDialog)
	}

	const validateModal = (modalForm) => {
		const bad = []
		modalForm.querySelectorAll('[data-equip-modal-required]').forEach((input) => {
			if (!input.value) {
				setError(input, TEXT.date)
				bad.push(input)
			}
		})
		const power = modalForm.elements.power
		if (power?.value.trim()) {
			const n = parse(power.value)
			if (Number.isNaN(n) || n <= 0) {
				setError(power, TEXT.number)
				bad.push(power)
			}
		}
		bad[0]?.focus()
		return bad.length === 0
	}

	const onReplaceSubmit = (e) => {
		e.preventDefault()
		if (!current || !validateModal(replaceForm)) return
		const f = replaceForm.elements
		const entry = { date: f.date.value, dateText: dateText(f.date.value), name: f.name.value.trim() || nameOf(current), power: f.power.value.trim(), comment: f.comment.value.trim() }
		const history = [entry, ...historyOf(current)].sort((a, b) => (a.date < b.date ? 1 : -1))
		current.querySelector('[data-equip-history]').value = JSON.stringify(history)
		const nameInput = current.querySelector('[data-equip-field="name"]')
		const powerInput = current.querySelector('[data-equip-field="power"]')
		if (f.name.value.trim()) nameInput.value = f.name.value.trim()
		if (entry.power) powerInput.value = entry.power
		const count = current.querySelector('[data-equip-count]')
		if (count) {
			count.textContent = String(history.length)
			count.hidden = false
		}
		recalc()
		closeDialog(replaceDialog)
		announce(TEXT.replaced)
	}

	const onOffSubmit = (e) => {
		e.preventDefault()
		if (!current || !validateModal(offForm)) return
		const row = current
		const id = row.dataset.equipId
		const get = (k) => row.querySelector(`[data-equip-field="${k}"]`)?.value.trim() || '—'
		const reason = offForm.elements.reason.value.trim()
		const replacements = historyOf(row).length
		const li = document.createElement('li')
		li.className = 'energy-equip__off'
		li.setAttribute('data-equip-off-row', '')
		li.dataset.equipId = id
		const hidden = (name, value) => {
			const input = document.createElement('input')
			input.type = 'hidden'
			input.name = `off[${id}][${name}]`
			input.value = value
			return input
		}
		const main = document.createElement('div')
		main.className = 'energy-equip__off-main'
		const name = document.createElement('span')
		name.className = 'energy-equip__off-name'
		name.setAttribute('data-equip-off-name', '')
		name.textContent = nameOf(row)
		const meta = document.createElement('span')
		meta.className = 'energy-equip__off-meta'
		meta.textContent = `${get('power')} кВт × ${get('qty')} шт. × ${get('hours')} ч · в работе до ${monthText(offForm.elements.date.value)}`
		main.append(name, meta)
		if (reason || replacements) {
			const why = document.createElement('span')
			why.className = 'energy-equip__off-meta'
			why.textContent = [reason, replacements ? `замен: ${replacements}` : ''].filter(Boolean).join(' · ')
			main.append(why)
		}
		li.append(hidden('id', id), hidden('to', offForm.elements.date.value), hidden('reason', reason), hidden('name', nameOf(row)), hidden('power', get('power')), hidden('qty', get('qty')), hidden('hours', get('hours')), hidden('history', row.querySelector('[data-equip-history]')?.value || '[]'), main)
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
		recalc()
		closeDialog(offDialog)
		announce(TEXT.off)
	}

	const onDeleteConfirm = (e) => {
		if (!e.target.closest('[data-equip-delete-confirm]') || !current) return
		focusAfter = removeRow(current)
		current = null
		closeDialog(deleteDialog)
	}
	// строка ушла из списка — нативный возврат фокуса некуда, ставим на соседнюю
	const onDialogClosed = () => {
		if (focusAfter?.isConnected) focusAfter.focus()
		focusAfter = null
	}

	// --- события формы ---
	const onClick = (e) => {
		if (e.target.closest('[data-equip-add]')) {
			addRow()
			return
		}
		const row = e.target.closest('[data-equip-row], [data-equip-off-row]')
		if (!row) return
		if (e.target.closest('[data-equip-replace]')) openReplace(row)
		else if (e.target.closest('[data-equip-off]')) openOff(row)
		else if (e.target.closest('[data-equip-delete]')) {
			if (row.hasAttribute('data-equip-new')) removeRow(row).focus()
			else if (isAdmin) openDelete(row)
		}
	}
	const onInput = (e) => {
		if (e.target.matches('[data-equip-field]')) recalc()
		if (e.target.closest('.field.is--error')) clearError(e.target)
		if (formError) formError.hidden = true
	}
	const onBlur = (e) => {
		if (e.target.matches('[data-equip-field], [data-passport-number]')) checkInput(e.target)
	}
	const onModalInput = (e) => clearError(e.target)

	// --- отправка ---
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
		if (formError) formError.hidden = true
		const bad = [...form.querySelectorAll('[data-equip-field], [data-passport-number]')].filter((input) => checkInput(input))
		if (bad.length) {
			bad[0].focus()
			announce(TEXT.invalid)
			return
		}
		setBusy(true)
		const action = form.getAttribute('action') || '#'
		if (action === '#') {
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
				if (el && !el.length) setError(el, message)
			})
			const rest = data.message || (Object.keys(fieldErrors).length ? TEXT.invalid : TEXT.failed)
			if (formError) {
				formError.textContent = rest
				formError.hidden = false
			}
			announce(rest)
		} catch (err) {
			if (err.name === 'AbortError' || !form.isConnected) return
			setBusy(false)
			if (formError) {
				formError.textContent = TEXT.failed
				formError.hidden = false
			}
			announce(TEXT.failed)
		} finally {
			controller = null
		}
	}

	recalc()
	form.addEventListener('click', onClick)
	form.addEventListener('input', onInput)
	form.addEventListener('focusout', onBlur)
	form.addEventListener('submit', onSubmit)
	replaceForm?.addEventListener('submit', onReplaceSubmit)
	replaceForm?.addEventListener('input', onModalInput)
	offForm?.addEventListener('submit', onOffSubmit)
	offForm?.addEventListener('input', onModalInput)
	deleteDialog?.addEventListener('click', onDeleteConfirm)
	;[replaceDialog, offDialog, deleteDialog].forEach((d) => d?.addEventListener('modal:closed', onDialogClosed))

	return () => {
		clearTimeout(timer)
		controller?.abort()
		form.removeEventListener('click', onClick)
		form.removeEventListener('input', onInput)
		form.removeEventListener('focusout', onBlur)
		form.removeEventListener('submit', onSubmit)
		replaceForm?.removeEventListener('submit', onReplaceSubmit)
		replaceForm?.removeEventListener('input', onModalInput)
		offForm?.removeEventListener('submit', onOffSubmit)
		offForm?.removeEventListener('input', onModalInput)
		deleteDialog?.removeEventListener('click', onDeleteConfirm)
		;[replaceDialog, offDialog, deleteDialog].forEach((d) => d?.removeEventListener('modal:closed', onDialogClosed))
	}
}
