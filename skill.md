# CONFIGURATION GLOBALE
skill_name: declaration_automatique_numerique_impôts_ci
version: 1.0
country: CI
currency: XOF
last_updated: 2026-12-20

# 1. IDENTIFICATION DE L'ENTREPRISE
requirements:
  ncc: # Numéro de Compte Contribuable (7 chiffres + 1 lettre)
    pattern: ^\d{7}[A-Z]$
    required: true
  rccm: # Registre du Commerce
    required: true
  code_naf: # Code NAF
    required: true
  regime_fiscal: # Identifié automatiquement ou manuellement
    type: enum
    options:
      - TCE # Taxe Communale (CA <= 5M FCFA)
      - TEE # Taxe d'État (5M < CA <= 50M FCFA)
      - RME # Micro-entreprise (50M < CA <= 200M FCFA)
      - RSI # Réel Simplifié (200M < CA <= 500M FCFA)
      - RNI # Réel Normal (CA > 500M FCFA)

# 2. LOGIQUE DE DÉTERMINATION DU RÉGIME
regime_determination:
  logic: |
    IF CA_TTC <= 5_000_000 THEN TCE
    ELSE IF CA_TTC <= 50_000_000 THEN TEE
    ELSE IF CA_TTC <= 200_000_000 THEN RME
    ELSE IF CA_TTC <= 500_000_000 THEN RSI
    ELSE RNI

# 3. CALCUL DES IMPÔTS SUR LES SOCIÉTÉS
tax_calculations:
  TCE:
    description: "Taxe Communale de l'Entreprenant"
    thresholds:
      negoce: 0.02 # 2%
      services: 0.025 # 2.5%
    base: CA_TTC
    filing: mensuelle
  TEE:
    description: "Taxe d'État de l'Entreprenant"
    thresholds:
      commerce: 0.04 # 4%
      general: 0.05 # 5%
    base: CA_TTC
    filing: mensuelle
  RME:
    description: "Régime Micro-entreprises"
    thresholds:
      general: 0.07 # 7%
      CGA: 0.05 # 5% (adhérents CGA)
    base: CA_TTC
    filing: mensuelle
  RSI:
    description: "Régime Réel Simplifié"
    tax_type: "Bénéfice réel + IMF minimum"
    is_computation: |
      IMPOSABLE = Bénéfice Net Comptable * Taux IS (25-30%)
      IMF = max(0.005 * CA_TTC, 3_000_000)
      IF IMPOSABLE < IMF THEN IMF_ECHEC = IMF
      ELSE IMF_ECHEC = IMPOSABLE
    minimum_perception: |
      # Le total des impôts (BIC+IMF+Patente) ne peut être inférieur 
      # au maximum du régime micro-entreprises (200M * 5% = 10M FCFA)
      MINIMUM_PAIEMENT = 10_000_000
    filing: trimestrielle + annuelle
  RNI:
    description: "Régime Réel Normal"
    tax_type: "Bénéfice réel + IMF minimum"
    is_computation: |
      IMPOSABLE = Bénéfice Net Comptable * Taux IS (25-30%)
      IMF = max(0.005 * CA_TTC, 3_000_000)
      IF IMPOSABLE < IMF THEN IMF_ECHEC = IMF
      ELSE IMF_ECHEC = IMPOSABLE
    minimum_perception: 10_000_000
    filing: trimestrielle + annuelle

# 4. TVA
tva:
  applicable: true
  regimes_assujettis:
    - RSI
    - RNI
    # Note: Les régimes TCE/TEE/RME sont exonérés de TVA mais doivent 
    # quand même déclarer s'ils ont des opérations assujetties
  taux:
    normal: 0.18
    reduit: 0.09 # agroalimentaire, intrants, etc.
    agro: 0.12 # produits transformés localement (depuis juin 2025)
  declaration:
    frequency: mensuelle
    deadline: 15 du mois suivant
    formula: |
      TVA_DUE = TVA_COLLECTEE - TVA_DEDUCTIBLE
      IF TVA_DUE > 0 THEN TVA_A_PAYER = TVA_DUE
      ELSE TVA_CREDITEE = TVA_DUE

# 5. IMPÔT SUR LES TRAITEMENTS ET SALAIRES (ITS)
its:
  description: "Impôt sur les Traitements et Salaires"
  applicable: true
  frequency: mensuelle
  retenu_a_la_source: true
  barème:
    - tranche_max: 75_000
      taux: 0.00
    - tranche_min: 75_001
      tranche_max: 240_000
      taux: 0.16
    - tranche_min: 240_001
      tranche_max: 800_000
      taux: 0.21
    - tranche_min: 800_001
      tranche_max: 2_400_000
      taux: 0.24
    - tranche_min: 2_400_001
      tranche_max: 8_000_000
      taux: 0.28
    - tranche_min: 8_000_001
      taux: 0.32
  RICF: # Réduction pour Charges de Famille
    parts:
      1: 0
      1.5: 5_500
      2: 11_000
      2.5: 16_500
      3: 22_000
      3.5: 27_500
      4: 33_000
      4.5: 38_500
      5: 44_000
  exonérations:
    - type: indemnité_transport
      limites:
        abidjan: 30_000
        bouake: 24_000
        autres: 20_000
    - type: allocations_familiales
      exonéré: true
  calcul: |
    BRUT_IMPOSABLE = SALAIRE_BRUT + PRIME + AVANTAGE_NATURE - EXONÉRATIONS
    ITS_BRUT = calcul_barème(BRUT_IMPOSABLE)
    ITS_NET = max(0, ITS_BRUT - RICF[parts])

# 6. CNPS ET CMU
social:
  CNPS:
    salarié: 0.063
    employeur: 0.077
    plafond: 3_375_000
  CMU:
    employeur: 0.015 # 1.5%
    salarié: 0.005 # 0.5%

# 7. AUTRES IMPÔTS
autres:
  patente:
    description: "Taxe professionnelle"
    calcul: "Variable selon commune et activité"
  contribution_foncier:
    description: "Taxe foncière"
    calcul: "Sur valeur locative"

# 8. ÉCHÉANCIER
calendar:
  mensuel:
    - type: TVA
      deadline: "15 du mois suivant"
    - type: ITS
      deadline: "15 du mois suivant"
    - type: CNPS
      deadline: "15 du mois suivant"
    - type: TCE/TEE/RME
      deadline: "15 du mois suivant"
  trimestriel:
    - type: acompte_IS
      deadlines: ["avril", "juin", "septembre"]
  annuel:
    - type: déclaration_bénéfice
      deadline: "30 mai" # 30 juin si audit
    - type: bilan
      deadline: "30 mai"

# 9. PLATEFORMES DE SOUMISSION
submission:
  e_impots:
    url: "https://e-impots.gouv.ci"
    method: "web_interface"
    file_upload: true
    api: false
  FNE:
    url: "https://fne.dgi.gouv.ci"
    method: "API"
    api_available: true
    requirements:
      - agrement_editeur: true
      - spec_techniques: "disponibles sur demande DGI"

# 10. IMPÔTS IMMOBILIERS (Fonciers)
# Ces impôts sont locaux (perçus par les Communes/Mairies)
# et non par la DGI centrale, mais souvent déclarés conjointement.

immobilier:
  foncier_bati:
    description: "Impôt sur les propriétés bâties (Maisons, Immeubles, Ateliers)"
    applicable: true
    contribuable: Propriétaire du bien
    base_imposable: "Valeur Locative Cadastrale (VLC)"
    
    # La VLC est estimée par la commune selon :
    # Surface habitable x Coefficient de localisation x Type de construction
    
    calcul:
      formule: |
        VLC = Surface_habitable_m2 * Taux_localisation * Coefficient_construction
        Impot_Du = VLC * Taux_Commune
      
      # Taux moyens observés (à adapter selon la Commune : Cocody, Yopougon, Bingerville...)
      taux_moyens:
        abidjan_ext: 0.125 # 12.5% (ex: Yopougon, Abobo)
        abidjan_centre: 0.15 # 15% (ex: Cocody, Plateau)
        province: 0.10 # 10% (Moyenne provinciale)
      
      # Exonérations possibles
      exonérations:
        - type: "construction_neuve"
          durée: "5 ans" # Exonération totale pendant 5 ans après achèvement
          condition: "Première déclaration du bien"
        - type: "habitation_pauvre"
          condition: "VLC < seuil défini par la commune"
          taux: 0.0

  foncier_non_bati:
    description: "Impôt sur les propriétés non bâties (Terrains nus, Terres agricoles)"
    applicable: true
    contribuable: Propriétaire du terrain
    base_imposable: "Revenu Cadastral"
    
    calcul:
      formule: |
        Revenu_Cadastral = Surface_m2 * Valeur_foncière_hectare
        Impot_Du = Revenu_Cadastral * Taux_Commune
      
      # Taux généralement plus bas que pour le bâti
      taux_moyens:
        abidjan: 0.05 # 5%
        province: 0.03 # 3%
      
      # Specificité: Les terrains agricoles peuvent être exonérés si exploités
      exonérations:
        - type: "terrain_agricole_exploité"
          condition: "Production agricole en cours"
          taux: 0.0
        - type: "terrain_inconstructible"
          condition: "Zones inondables ou protégées"
          taux: 0.0

  taxe_ordure_ménagère:
    description: "Redevance pour la collecte des ordures ménagères"
    applicable: true
    calcul:
      formule: |
        IF proprietaire_occupe THEN Base = VLC * 0.10
        ELSE Base = VLC * 0.20 # Taux majoré pour locataires/vides
      
      # Cette taxe est souvent incluse dans l'avis de foncier global

  taxe_de_protection_civile:
    description: "Taxe pour les services de protection civile"
    applicable: true
    calcul:
      formule: "Montant forfaitaire par unité de propriété (fixé annuellement par le Conseil Municipal)"

# 11. DONNÉES NÉCESSAIRES POUR LE CALCUL IMMOBILIER
données_immobilieres:
  requises:
    - adresse_complete # Pour déterminer la commune et le coefficient local
    - nature_bien: enum["bati", "non_bati", "mixte"]
    - surface_totale_m2: float
    - surface_habitable_m2: float # Uniquement pour le bâti
    - annee_construction: int # Pour vérifier les exonérations 5 ans
    - etat_bien: enum["neuf", "ancien", "en_réparation"]
    - usage: enum["habitation_principale", "locative", "professionnel", "agricole"]
    - titre_foncier: enum["permis_d_occuper", "titre_de_propriété", "convention"] # Influence la preuve de propriété

# 12. ÉCHÉANCIER IMMOBILIER
calendar_immobilier:
  première_déclaration:
    deadline: "31 janvier de l'année suivant l'achèvement ou la prise de possession"
    action: "Déclaration de construction neuve ou acquisition"
  déclaration_annuelle:
    deadline: "31 janvier de chaque année"
    action: "Renouvellement de la déclaration foncière (si changement de valeur)"
  paiement:
    deadline: "Généralement en 2 ou 3 fois avant le 31 mars"
    mode: "Banque ou Mobile Money (via e-impots)"