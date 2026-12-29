"""Gera ts/timeTables.ts: seno/cosseno da hora do dia pre-calculados (1440 minutos).
Motivo: os modelos dividem exatamente em valores discretos dessas features; sin/cos de numpy e de JavaScript diferem no
ultimo bit e trocariam o ramo da arvore. A tabela garante valores identicos ao treinamento."""
import numpy as np, json
m = np.arange(1440); hr = (m//60) + (m%60)/60
t = {'hs': np.sin(2*np.pi*hr/24), 'hc': np.cos(2*np.pi*hr/24), 'hs2': np.sin(4*np.pi*hr/24), 'hc2': np.cos(4*np.pi*hr/24)}
out = '// GERADO por python/gen_time_tables.py - nao editar\nexport const TIME_TABLES = ' + json.dumps({k: [float(x) for x in v] for k, v in t.items()}) + ' as const;\n'
open('../ts/timeTables.ts', 'w').write(out); print('ok', len(out))
