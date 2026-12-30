// The library page as the daemon's home page: when it is up, and its New menu (`oa-menu`), where everything the person
// can start is. Selectors; `*_READY` is an expression.

/** The library is on screen, read (its types and artifacts come together), New in its heading. */
export const HOME_READY = "!!document.querySelector('.oa-tools [data-testid=new]') && !document.querySelector('.oa-skeleton')";
/** New, in the heading (an empty library has one more under its words, `empty-new`). */
export const NEW = '.oa-tools [data-testid=new]';
/** A type in the open New menu: a built-in one, or a template in the list beside it ({@link NEW_TEMPLATES}). */
export const newItem = type => `.oa-menu [role=menuitem][data-type="${type}"]`;
/** Templates in the open New menu: its list is beside it. */
export const NEW_TEMPLATES = '.oa-menu [data-testid=new-templates]';
/** A template on the line over the artifacts, by its card's key (`<slug>@<marketplace>`, `local:<id>`): starts it, or shows its details. */
export const homeTemplate = key => `[data-testid=home-templates] [data-gallery-card="${key}"] .oa-shelf-open`;
