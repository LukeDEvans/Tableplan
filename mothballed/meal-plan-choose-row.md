# Meal Plan's empty "choose" row (retired 2026-12-11)

Until 2026-12-11 every meal on the Meal Plan showed an empty row of four choices —
Recipe (stacked dishes), Ingredient (broccoli), Out (map pin), Leftovers — and "+" added
another such row. The owner replaced it: "+" now opens a small menu with the same four choices
(`openMealAddChooser` in `mealplan-ui.js`), and a meal lists only what's actually in it.
The data never stored the empty rows (`compactSlotEntries` drops blanks), so nothing about
saved plans changed. Nothing here is loaded by the app.

To restore: put the template below back as the `!entry && !isEditing` branch of
`mealEntryTemplate`, render every entry from `mealEntryList` in `slotTemplate` (not only
filled ones), re-bind the four `data-pick-meal-entry` / `data-pick-ingredient-entry` /
`data-special-meal-choice` buttons and the row's `contextmenu` → `openEmptyMealEntryMenu`
in `renderPlanner`, and bring back `addMealEntry` (appends `""`). The row's styles
(`.meal-pick-group`, `.meal-pick-slot`, `.meal-special-choice`) are still in styles.css —
the Auto-fill rules window uses them.

## The row (`mealEntryTemplate`)

```js
if (!entry && !isEditing) {
  return `
    <div class="meal-entry" data-empty-meal-entry data-day="${day.id}" data-meal="${escapeHtml(meal)}" data-index="${index}">
      <div class="meal-pick-group">
        <button class="meal-pick-slot" type="button" data-pick-meal-entry data-day="${day.id}" data-meal="${escapeHtml(meal)}" data-index="${index}" title="Choose recipe" aria-label="Choose recipe">
          ${stackedDishesIconTemplate()}
        </button>
        <button class="meal-special-choice meal-ingredient-choice" type="button" data-pick-ingredient-entry data-day="${day.id}" data-meal="${escapeHtml(meal)}" data-index="${index}" title="Choose ingredient" aria-label="Choose ingredient">
          ${broccoliIconTemplate()}
        </button>
        <button class="meal-special-choice" type="button" data-special-meal-choice="out" data-day="${day.id}" data-meal="${escapeHtml(meal)}" data-index="${index}" title="Out" aria-label="Out">
          ${outMealIconTemplate()}
        </button>
        <button class="meal-special-choice" type="button" data-special-meal-choice="leftovers" data-day="${day.id}" data-meal="${escapeHtml(meal)}" data-index="${index}" title="Leftovers" aria-label="Leftovers">
          ${leftoversIconTemplate()}
        </button>
      </div>
    </div>
  `;
}
```

## "+" (added another empty row)

```js
function addMealEntry(day, meal) {
  const week = weekState();
  const entries = slotEntries(week.slots?.[day]?.[meal]);
  if (mealEntryList(entries, meal).some((entry) => !entry)) return;
  setMeal(day, meal, [...entries, ""]);
}
```

## Right-click on an empty row → Paste meal

(Paste now sits in the "+" menu when a meal has been copied.)

```js
function openEmptyMealEntryMenu(event) {
  if (!copiedMealEntry) return;
  event.preventDefault();
  event.stopPropagation();
  closeFolderMenu();

  const entry = event.currentTarget;
  const day = entry.dataset.day;
  const meal = entry.dataset.meal;
  const index = Number(entry.dataset.index);
  if (!day || !meal || Number.isNaN(index)) return;

  const menu = document.createElement("div");
  menu.className = "folder-context-menu meal-entry-context-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = `
    <button type="button" role="menuitem" data-paste-meal-entry-menu data-day="${escapeHtml(day)}" data-meal="${escapeHtml(meal)}" data-index="${index}">
      Paste meal
    </button>
  `;

  document.body.append(menu);
  const sourceRect = event.currentTarget?.getBoundingClientRect?.();
  const rawX = event.clientX || sourceRect?.right || 10;
  const rawY = event.clientY || sourceRect?.bottom || 10;
  const x = Math.min(rawX, window.innerWidth - menu.offsetWidth - 10);
  const y = Math.min(rawY, usableViewportBottom() - menu.offsetHeight - 10);
  menu.style.left = `${Math.max(10, x)}px`;
  menu.style.top = `${Math.max(10, y)}px`;

  const pasteButton = menu.querySelector("[data-paste-meal-entry-menu]");
  let didPaste = false;
  const pasteFromMenu = (pasteEvent) => {
    pasteEvent.preventDefault();
    pasteEvent.stopPropagation();
    if (didPaste) return;
    didPaste = true;
    const target = pasteEvent.currentTarget;
    closeFolderMenu();
    pasteMealEntry(target.dataset.day, target.dataset.meal, Number(target.dataset.index));
  };
  pasteButton.addEventListener("pointerdown", pasteFromMenu);
  pasteButton.addEventListener("mousedown", pasteFromMenu);
  pasteButton.addEventListener("click", pasteFromMenu);
}
```
