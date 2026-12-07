// Svetlý/tmavý režim ešte pred vykreslením, aby stránka neblikla.
// Zdrojom je nastavenie v chrome.storage, tu je jeho kópia (zapisuje ju applyTheme v store.js).
if (localStorage.theme === 'light' || localStorage.theme === 'dark') document.documentElement.dataset.theme = localStorage.theme;
