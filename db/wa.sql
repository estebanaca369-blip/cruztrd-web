-- WhatsApp de CruzTRD (D1: cruztrd-wa). Conversaciones, mensajes y eventos del embudo.
-- Separado de Declárame. Las claves que un cliente escriba por error se tapan antes de guardar.
CREATE TABLE IF NOT EXISTS wa_conv (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  wa_id                   TEXT NOT NULL UNIQUE,
  nombre_perfil           TEXT,
  nombre_crm              TEXT,
  empresa                 TEXT,
  estado                  TEXT NOT NULL DEFAULT 'ia',      -- ia | humano | cerrada
  etapa                   TEXT NOT NULL DEFAULT 'nuevo',   -- nuevo | calificado | cotizado | reunion | cliente | descartado
  resumen                 TEXT,
  motivo                  TEXT,
  notas                   TEXT,
  sin_leer                INTEGER NOT NULL DEFAULT 0,
  creada_at               INTEGER NOT NULL,
  ultimo_entrante_at      INTEGER,
  ultimo_mensaje_at       INTEGER,
  primera_resp_ia_at      INTEGER,
  derivada_at             INTEGER,
  tomada_por              TEXT,
  tomada_at               INTEGER,
  primera_resp_humana_at  INTEGER,
  cerrada_at              INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wa_conv_ult ON wa_conv (ultimo_mensaje_at DESC);

CREATE TABLE IF NOT EXISTS wa_msg (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id    INTEGER NOT NULL REFERENCES wa_conv(id) ON DELETE CASCADE,
  wa_msg_id  TEXT UNIQUE,
  dir        TEXT NOT NULL,          -- in | out
  autor      TEXT NOT NULL,          -- cliente | ia | humano
  tipo       TEXT NOT NULL,
  texto      TEXT,
  creado_at  INTEGER NOT NULL,
  estado     TEXT,
  error      TEXT,
  por        TEXT
);
CREATE INDEX IF NOT EXISTS idx_wa_msg_conv ON wa_msg (conv_id, creado_at);

CREATE TABLE IF NOT EXISTS wa_evento (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id    INTEGER,
  tipo       TEXT NOT NULL,          -- etapa | derivada | tomada | respuesta_humana | cerrada | error_*
  detalle    TEXT,
  creado_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_evento ON wa_evento (conv_id, creado_at);
