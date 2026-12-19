# dani

Estimation des impôts en Côte d'Ivoire (régime, impôt de l'entreprise, TVA, ITS/CNPS/CMU, foncier, échéances). Règles : [`skill.md`](skill.md).
Le calculateur s'utilise sans compte et calcule dans le navigateur (`site/calc.js`) ; la connexion est facultative.
Produit de **regisse-platform** : connexion par le service `auth` (SSO), API FastAPI avec `regisse_kit`, site statique, tout derrière le Caddy partagé.

| Dossier | Rôle |
|---|---|
| `backend/` | API `/v1/*`, déclarations, rappels WhatsApp, jetons `auth` vérifiés localement (app `taxpayer`, audience `dani`) |
| `site/` | Interface statique (CSP stricte, pas de script ni style en ligne, jeton en mémoire seulement) |
| `deploy/` | Route Caddy `dani.<domaine>` : site, `/api/v1/*`, et la connexion `/auth/v1/*` (liste blanche) |

## Mettre en service (staging)

1. `regisse-platform/infra`: `make new-product NAME=dani UPSTREAM=dani-web:8000` (base `db_dani`), puis `scripts/add-service-key.sh dani`.
2. Déployer la config `auth` qui connaît le produit `dani` (`regisse-platform/auth/app/config.py`).
3. `regisse-platform/infra/scripts/make-product-env.sh dani .env.platform --defaults platform.env.defaults`
4. `make up`, puis `deploy/install-web.sh`.

## Rappels WhatsApp

- Gratuit et sans compte pour le calcul ; un compte seulement pour les rappels. Le code d'activation est envoyé par l'équipe (file d'attente d'`auth`).
- Données gardées pour les rappels : numéro vérifié (chiffré AES-256-GCM), échéances choisies, date du consentement, journal des envois sans numéro.
  Effacées par « Arrêter les rappels », par une réponse STOP, ou quand le compte est fermé (constaté avant l'envoi suivant).
- Un seul message par personne, échéance et date ; entre 8 h et 18 h (Abidjan) ; 3 ou 7 jours avant.
- **Aucun message ne part tant que `DANI_WA_MODE=log`.** Pour `live` : faire approuver par Meta le modèle `dani_rappel_echeance`
  (catégorie Utilitaire, `fr`) : « Rappel dani : {{1}} à régler avant le {{2}}. Répondez STOP pour ne plus recevoir ces messages. »,
  puis déclarer le webhook `https://dani-api.<domaine>/webhooks/whatsapp`.
- Meta n'accepte qu'une adresse de webhook par application : scolaris en utilise déjà une. Il faut une application Meta propre à dani, ou un aiguilleur.

## Déclaration du mois

Quatre étapes (entreprise, ventes, salariés, récapitulatif), utilisables sans compte ; la connexion n'est demandée que pour enregistrer.

- Mensuel seulement : taxe du régime (TCE/TEE/RME) ou TVA avec report du crédit (RSI/RNI), ITS, CNPS et CMU. L'IS (acomptes, annuel) n'y est pas.
- **dani ne transmet rien** à la DGI ni à la CNPS : la personne reporte les montants sur e-impots. Le PDF n'est pas un formulaire officiel.
- Entreprise, salariés et déclarations sont chiffrés en base (AES-256-GCM) ; les totaux enregistrés sont recalculés par le serveur.
  Effacement par le bouton du récapitulatif. Une entreprise par compte.
- Limite : si un compte est fermé dans `auth` sans rappel actif, ses données dani ne sont pas effacées automatiquement.

## Mes comptes

Recettes, achats et dépenses (montant TTC, TVA 0/9/12/18 %), totaux du mois, export CSV, et reprise des montants dans la déclaration.
Chaque achat ou dépense peut porter la photo du reçu (JPEG réduit sur l'appareil, sans métadonnées, chiffré en base, 1 Mo et
1 000 photos au plus par compte ; la base et ses sauvegardes grossissent en conséquence).
Utilisable sans compte (en mémoire) ; connecté, chaque écriture est enregistrée, chiffrée sauf sa date. 20 000 écritures au plus par compte.
C'est un suivi de caisse, **pas une comptabilité SYSCOHADA**.

**Traçabilité de la TVA.** Le serveur numérote chaque écriture et date son enregistrement. Une écriture enregistrée ne se modifie pas
et ne se supprime pas : elle s'annule et reste au journal (seul l'effacement de toutes les données l'enlève). Chaque déclaration
RSI/RNI fige la liste des ventes justifiant la TVA collectée et l'écart avec le montant saisi. Ce n'est pas la facture normalisée
électronique (FNE) de la DGI.

## Sécurité

- Toutes les routes `/v1/*` exigent un jeton EdDSA valide (issuer, audience, expiration), app `taxpayer`, sans changement de mot de passe en attente.
- Entrées strictes (champs inconnus refusés, montants bornés à 10^13, listes fermées) ; erreurs sans détail interne.
- En-têtes via `regisse_kit` (CSP `default-src 'none'`, `no-store`, HSTS en prod), logs masqués, `/metrics` protégé et jamais routé.
- Conteneurs non-root, système de fichiers en lecture seule, capacités retirées. Corps de requête limité à 64 Ko par Caddy.
- Limitation de débit : celle de `auth` pour la connexion ; pas de limiteur propre à dani (à ajouter côté Cloudflare, voir `regisse-platform/next_steps.md` n°7).

## Tests

`make test` (serveur) et `make parity` (le calcul du navigateur concorde avec celui du serveur).
