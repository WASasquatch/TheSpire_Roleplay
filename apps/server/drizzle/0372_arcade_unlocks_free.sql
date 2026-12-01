-- Arcade promo: the three one-time game unlocks (Eidolon Tamer, Urugal's
-- Descent, Grimhold cabinet) cost 0 on every server. Ownership is still a
-- `purchase_<key>` ledger row, so anyone who unlocks during the promo keeps
-- the game after prices return. To end the promo, ship a migration restoring
-- 2500 / 2000 / 3000 and revert the *_UNLOCK_COST display constants in
-- packages/shared (arcade.ts, urugal.ts, grimhold.ts). Admins can also
-- retune any of these from the Flair panel.
UPDATE `cosmetics` SET `cost` = 0
WHERE `key` IN ('flair_eidolon_tamer', 'flair_urugal_descent', 'flair_grimhold');
