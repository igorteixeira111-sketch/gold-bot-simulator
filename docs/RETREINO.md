# Retreino dos modelos de reversão

O retreino trimestral usa `python/train_export.py <base.pkl> <saida>` sobre uma base consolidada M1 de 2010–2026 fornecida por terceiros e não versionada neste repositório.

Antes de substituir `dir15.json`, `dir60.json` ou `vol60.json`, versionar os modelos como `dir60.vN.json` e manter o modelo anterior disponível. A substituição só é permitida se:

1. o teste de paridade passar na janela dourada real atual com diferença máxima de features < 1e-6 e probabilidades < 1e-6;
2. o profit factor fora da amostra do período mais recente não piorar em relação ao modelo anterior.

É obrigatório testar volume real antes do retreino. Se a fonte não entregar volume em pelo menos 90% das velas, não se deve ativar os modelos atuais; primeiro execute o treino com `--drop vol_rel`, ajuste as features TypeScript correspondentes e repita a validação fora da amostra.
