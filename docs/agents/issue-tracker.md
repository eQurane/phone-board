# GitHub Issues

Спецификации и задачи Phone Box живут в [eQurane/phone-board](https://github.com/eQurane/phone-board/issues). Перед первой записью в сессии проверь цель через `gh repo view --json nameWithOwner`. При работе из другого каталога указывай `-R eQurane/phone-board`.

## От замысла до реализации

1. `grill-with-docs` — сверь [план](https://chatgpt.com/space/page_968c08e937b081918301141730b11ea5) с текущей версией. Уточни открытые вопросы, отдели предложения от принятых решений. Обнови [словарь и решения](domain.md).
2. `to-spec` — согласуй, через какие интерфейсы проверять поведение. Опубликуй спецификацию отдельной родительской задачей с целями, сценариями, решениями, проверками и границами работы.
3. `to-tickets` — согласуй с пользователем разбиение и зависимости. Каждая подзадача даёт самостоятельно проверяемый результат и содержит критерии приёмки. Создавай сначала блокирующие задачи, затем зависимые. Сохрани родительскую спецификацию открытой.
4. `implement` — прочитай задачу, комментарии и родительскую спецификацию. Выбери подзадачу без открытых блокировок. Проверь поведение через согласованные интерфейсы, по возможности используй TDD. Выполни проверки проекта, создай коммит в текущей ветке, проведи ревью и зафиксируй исправления отдельно.

## Команды GitHub CLI

- Список и чтение — `gh issue list --state open --label ready-for-agent` и `gh issue view N --json title,body,comments,labels,parent,blockedBy`.
- Спецификация — `gh issue create --title "…" --body-file spec.md --label ready-for-agent`.
- Подзадача — `gh issue create --parent N --title "…" --body-file ticket.md --label ready-for-agent --blocked-by A,B`. Для независимой задачи опусти `--blocked-by`. Если GitHub не поддерживает связи, укажи в описании `Part of #N` и `Blocked by: #A, #B`.
- Число открытых блокировок — `gh api repos/eQurane/phone-board/issues/N --jq .issue_dependencies_summary.blocked_by`. При текстовых зависимостях проверь состояние каждой вручную.
- Метки — `gh issue edit N --add-label needs-info --remove-label needs-triage`. См. [назначение меток](triage-labels.md).
- При закрытии укажи результат, коммит и проверки через `gh issue comment N --body "…"`, затем выполни `gh issue close N`.

**PRs as a request surface: no.** Внешние pull requests не входят в очередь разбора.
