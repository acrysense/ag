# Обмен с 1С

Страница статусов обменов с 1С. Шаблоны — `app/components/sections/sync/`, пример разметки —
`dist/sync.html`. Пункт «Обмен с 1С» — в группе CRM бокового и мобильного меню, иконка
`#icon-site-sync`.

## Страница

Внутри `wrapper__main`:

```html
<div class="wrapper__wide">
  <div class="sync-page">
    <!-- крошки (components/Breadcrumbs) -->
    <!-- SyncHero: h1 и место на диске -->
    <div class="sync-board">
      <section class="sync-board__group" aria-label="Аптеки"><!-- карточки SyncCard --></section>
      <section class="sync-board__group" aria-label="Сотрудники">…</section>
      <section class="sync-board__group" aria-label="Показатели">…</section>
    </div>
  </div>
</div>
```

Группа — колонка на компьютере; на телефоне все карточки идут одним списком в порядке групп.
Пустую группу не выводить.

## Место на диске

Под заголовком вместо описания — свободное место на диске сайта, на всех ширинах:

```html
<p class="sync-hero__disk">Свободно на диске: <strong class="sync-hero__disk-value">91 ГБ</strong> из 312 ГБ</p>
```

Мало места (меньше 10%) — добавить `sync-hero__disk--low`, строка станет красной. PHP не смог
узнать размер — строку не выводить (можно вывести прежнее описание `p.sync-hero__text`).

```php
$root = $_SERVER['DOCUMENT_ROOT'];
$free = @disk_free_space($root);
$total = @disk_total_space($root);
if ($free !== false && $total) {
    $gb = fn($bytes) => number_format($bytes / 1073741824, 0, ',', ' ') . ' ГБ';
    $low = $free / $total < 0.1 ? ' sync-hero__disk--low' : '';
    // <p class="sync-hero__disk<?= $low ?>">Свободно на диске: <strong class="sync-hero__disk-value"><?= $gb($free) ?></strong> из <?= $gb($total) ?></p>
}
```

## Карточка

Разметка — `SyncCard.hbs`. Главное:

- `article.sync-card.sync-card--{state}` с `id` (постоянный, уникальный), `data-state`,
  `data-run-href`, `data-status-href`, `data-started`.
- `state`: `running` — выполняется, `queue` — в очереди, `success`, `never` — не запускался,
  `error`. Статус в шапке — `.sync-status.sync-status--{state}`.
- Раскрыта при загрузке — `open` у `details`. Разумно раскрывать выполняющиеся и с ошибкой.
- Строки без значения не выводить (нет логов — нет строк «Лог …», нет счётчиков — нет блока).
- Нет права на ручной запуск — не выводить `.sync-card__run` и `data-run-href`.
- Поле периода — выпадающий список ЛК (`components/Select`, разметка — в `SyncCard.hbs`), только у
  обменов, где период нужен. Пока обмен идёт, у его обёртки `inert`.
- Сообщение под кнопкой — `.sync-card__message--success` или `--error`, ссылка на лог —
  `.sync-card__link`.
- У выполняющегося в `data-started` — время начала (ISO 8601 с часовым поясом), от него идёт
  таймер. Без него таймер считает с открытия страницы.
- Подсказка «?» — скрипт, описание, ссылка на документацию; нет описания — нет кнопки.

## Запросы

Оба отвечают JSON.

- **Запуск** — `POST` на `data-run-href`: `sessid` и значение поля периода (по его `name`).
  Ответ `{ "status": "running" | "queue", "startedAt": "…" }`; отказ — код 4xx/5xx или другой
  `status` и `{ "message": "текст для пользователя" }`.
- **Статус** — `GET` на `data-status-href`, раз в 5 секунд, пока обмен идёт:
  `{ "status": "running" | "queue" | "success" | "error" }`.

Когда статус перестал быть `running`/`queue`, скрипт заново запрашивает текущую страницу и
заменяет карточку по `id`: итог обмена (дата, счётчики, сообщение) выводит шаблон, отдельный
ответ с ними не нужен.

`data-run-method="get"` — только для демо со статичными JSON, на сервере не ставить.
