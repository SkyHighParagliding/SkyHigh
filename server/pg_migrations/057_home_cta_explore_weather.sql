-- Home page second button (Jon, 15 Dec 2026). Only if it still has the old text.
UPDATE settings SET value = 'Explore Sites & Weather' WHERE key = 'homeCta2Text' AND value = 'Explore Sites';
