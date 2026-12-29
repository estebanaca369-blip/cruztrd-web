-- Línea IA de CruzTRD (28/12/2026): números de WhatsApp que CruzTRD alquila a negocios ($19,99/mes).
-- Cada número (phone_number_id) es de UN negocio. Sus clientes, mensajes y pedidos van aparte de los contactos
-- comerciales de CruzTRD (wa_conv), porque son de otro dueño: el panel de cada negocio solo ve lo suyo.
-- functions/api/whatsapp-negocio.js crea estas tablas solo si faltan (CREATE ... IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS negocio (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  slug               TEXT NOT NULL UNIQUE,              -- para el panel: cruztrd.com/negocio/?n=<slug>
  phone_number_id    TEXT UNIQUE,                       -- el número de Meta que tiene asignado (NULL = sin número)
  telefono           TEXT,                              -- el número visible, p. ej. +593 9...
  nombre             TEXT NOT NULL,
  logo_url           TEXT,
  color              TEXT,                              -- #RRGGBB del panel
  correo             TEXT NOT NULL,                     -- dueño: recibe el enlace de entrada y los avisos
  brief              TEXT,                              -- lo que contó el negocio (formulario, Instagram, web)
  conocimiento       TEXT,                              -- lo que sabe la IA: horarios, zona, envíos, preguntas frecuentes
  campos             TEXT NOT NULL DEFAULT '[]',        -- JSON [{clave, nombre}] campos del CRM
  catalogo           TEXT NOT NULL DEFAULT '[]',        -- JSON [{codigo, nombre, precio, detalle}]
  pago               TEXT,                              -- cómo le pagan al negocio (lo dice la IA tal cual)
  estado             TEXT NOT NULL DEFAULT 'piloto',    -- piloto | activo | pausado (al cancelar, la fila se borra)
  tope_ia_mes        INTEGER NOT NULL DEFAULT 1500,     -- respuestas de la IA al mes (cuida el costo)
  sesion_ver         INTEGER NOT NULL DEFAULT 1,        -- sube al cambiar el correo o al cerrar sesiones: invalida las cookies
  creado_at          INTEGER NOT NULL,
  cancelado_at       INTEGER,
  modulos            TEXT NOT NULL DEFAULT '{}'         -- JSON {pedidos: false} apaga el módulo; lo que falta va encendido
);

CREATE TABLE IF NOT EXISTS neg_conv (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  negocio_id         INTEGER NOT NULL REFERENCES negocio(id),
  wa_id              TEXT NOT NULL,
  nombre_perfil      TEXT,
  nombre             TEXT,
  datos              TEXT NOT NULL DEFAULT '{}',        -- JSON con los campos del CRM del negocio
  etapa              TEXT NOT NULL DEFAULT 'nuevo',     -- nuevo | interesado | pedido | cliente | descartado
  estado             TEXT NOT NULL DEFAULT 'ia',        -- ia | humano
  resumen            TEXT,
  motivo             TEXT,
  sin_leer           INTEGER NOT NULL DEFAULT 0,
  creada_at          INTEGER NOT NULL,
  ultimo_entrante_at INTEGER,
  ultimo_mensaje_at  INTEGER,
  derivada_at        INTEGER,
  UNIQUE (negocio_id, wa_id)
);
CREATE INDEX IF NOT EXISTS idx_neg_conv_ult ON neg_conv (negocio_id, ultimo_mensaje_at DESC);

CREATE TABLE IF NOT EXISTS neg_msg (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  negocio_id INTEGER NOT NULL,
  conv_id    INTEGER NOT NULL REFERENCES neg_conv(id),
  wa_msg_id  TEXT UNIQUE,
  dir        TEXT NOT NULL,            -- in | out
  autor      TEXT NOT NULL,            -- cliente | ia | humano
  tipo       TEXT NOT NULL,
  texto      TEXT,
  creado_at  INTEGER NOT NULL,
  estado     TEXT,
  error      TEXT
);
CREATE INDEX IF NOT EXISTS idx_neg_msg_conv ON neg_msg (conv_id, creado_at);
CREATE INDEX IF NOT EXISTS idx_neg_msg_mes ON neg_msg (negocio_id, autor, creado_at);

CREATE TABLE IF NOT EXISTS neg_pedido (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  negocio_id  INTEGER NOT NULL,
  conv_id     INTEGER NOT NULL,
  items       TEXT NOT NULL,           -- JSON [{codigo, nombre, cantidad, precio, subtotal}] con precios del catálogo
  total_cent  INTEGER NOT NULL,
  nota        TEXT,
  estado      TEXT NOT NULL DEFAULT 'nuevo',  -- nuevo | confirmado | pagado | entregado | cancelado
  creado_at   INTEGER NOT NULL,
  cambiado_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_neg_pedido ON neg_pedido (negocio_id, creado_at DESC);

-- Panel de cada negocio: pedidos de enlace de entrada (uno por minuto) y enlaces ya usados (una sola vez).
CREATE TABLE IF NOT EXISTS neg_acceso (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL, pedido_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS neg_enlace (firma TEXT PRIMARY KEY, usado_at INTEGER NOT NULL);

-- Números de negocios que cancelaron: 15 días contestando «Este número ya no atiende a [nombre]» y después se borra la
-- fila y el número se puede asignar a otro negocio. Al cancelar se borra todo lo demás del negocio en ese momento.
CREATE TABLE IF NOT EXISTS neg_reposo (
  phone_number_id TEXT PRIMARY KEY,
  telefono        TEXT,
  nombre          TEXT NOT NULL,       -- lo único que se conserva del negocio, para la respuesta automática
  cancelado_at    INTEGER NOT NULL,
  libre_at        INTEGER NOT NULL
);
-- A quién ya se le contestó (una vez al día). «quien» es una huella (HMAC), no el número de la persona.
CREATE TABLE IF NOT EXISTS neg_reposo_aviso (phone_number_id TEXT NOT NULL, quien TEXT NOT NULL, avisado_at INTEGER NOT NULL, PRIMARY KEY (phone_number_id, quien));

-- El chat «Arma tu CRM» del panel: la conversación con la IA y lo que propuso, que no vale hasta que el dueño lo activa.
CREATE TABLE IF NOT EXISTS neg_armado (
  negocio_id INTEGER PRIMARY KEY REFERENCES negocio(id),
  chat       TEXT NOT NULL DEFAULT '[]',   -- JSON [{de: yo|ia, texto}], los últimos 20
  propuesta  TEXT,                         -- JSON con solo lo que cambia
  base       TEXT,                         -- cómo estaba la ficha al proponer: si cambió por otro lado, no se activa
  ver        INTEGER NOT NULL DEFAULT 1,   -- sube con cada cambio: se activa solo lo que el dueño está viendo
  mes        INTEGER NOT NULL DEFAULT 0,
  usos       INTEGER NOT NULL DEFAULT 0    -- mensajes del mes
);
