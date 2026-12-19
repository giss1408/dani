# dani

Estimation des impôts en Côte d'Ivoire (régime, impôt de l'entreprise, TVA, ITS/CNPS/CMU, foncier, échéances). Règles : [`skill.md`](skill.md).
Le calculateur s'utilise sans compte et calcule dans le navigateur (`site/calc.js`) ; la connexion est facultative.
Produit de **regisse-platform** : connexion par le service `auth` (SSO), API FastAPI avec `regisse_kit`, site statique, tout derrière le Caddy partagé.

| Dossier | Rôle |
|---|---|
| `backend/` | API `/v1/*`, rappels WhatsApp, jetons `auth` vérifiés localement (app `taxpayer`, audience `dani`) |
| `site/` | Interface statique (CSP stricte, pas de script ni style en ligne, jeton en mémoire seulement) |
| `deploy/` | Route Caddy `dani.<domaine>` : site, `/api/v1/*`, et la connexion `/auth/v1/*` (liste blanche) |

## Mettre en service (staging)

1. `regisse-platform/infra`: `make new-product NAME=dani UPSTREAM=dani-web:8000` (base `db_dani`), puis `scripts/add-service-key.sh dani`.
2. Déployer la config `auth` qui connaît le produit `dani` (`regisse-platform/auth/app/config.py`).
3. `regisse-platform/infra/scripts/make-product-env.sh dani .env.platform --defaults platform.env.defaults`
4. `make up`, puis `deploy/install-web.sh`.

## Rappels WhatsApp

- Gratuit et sans compte pour le calcul ; un compte seulement pour les rappels. Le code d'activation est envoyé par l'équipe (file d'attente d'`auth`).
- Données gardées : numéro vérifié (chiffré AES-256-GCM), échéances choisies, date du consentement, journal des envois sans numéro.
  Effacées par « Arrêter les rappels », par une réponse STOP, ou quand le compte est fermé (constaté avant l'envoi suivant).
- Un seul message par personne, échéance et date ; entre 8 h et 18 h (Abidjan) ; 3 ou 7 jours avant.
- **Aucun message ne part tant que `DANI_WA_MODE=log`.** Pour `live` : faire approuver par Meta le modèle `dani_rappel_echeance`
  (catégorie Utilitaire, `fr`) : « Rappel dani : {{1}} à régler avant le {{2}}. Répondez STOP pour ne plus recevoir ces messages. »,
  puis déclarer le webhook `https://dani-api.<domaine>/webhooks/whatsapp`.
- Meta n'accepte qu'une adresse de webhook par application : scolaris en utilise déjà une. Il faut une application Meta propre à dani, ou un aiguilleur.

## Sécurité

- Toutes les routes `/v1/*` exigent un jeton EdDSA valide (issuer, audience, expiration), app `taxpayer`, sans changement de mot de passe en attente.
- Entrées strictes (champs inconnus refusés, montants bornés à 10^13, listes fermées) ; erreurs sans détail interne.
- En-têtes via `regisse_kit` (CSP `default-src 'none'`, `no-store`, HSTS en prod), logs masqués, `/metrics` protégé et jamais routé.
- Conteneurs non-root, système de fichiers en lecture seule, capacités retirées. Corps de requête limité à 64 Ko par Caddy.
- Limitation de débit : celle de `auth` pour la connexion ; pas de limiteur propre à dani (à ajouter côté Cloudflare, voir `regisse-platform/next_steps.md` n°7).

## Tests

`make test` (serveur) et `make parity` (le calcul du navigateur concorde avec celui du serveur).
