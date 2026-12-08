# JUMBO — TEK CONTAINER (all-in-one): React SPA + nginx + FastAPI/uvicorn.
#   nginx :8080  →  ÖN KAPI (önyüz): /api → 127.0.0.1:5000 (uvicorn) , /* → frontend :9080
#   nginx :9080  →  React SPA statik (frontend)
#   uvicorn :5000 → backend
#   supervisord her iki süreci yönetir; imaj OpenShift arbitrary-UID uyumludur.
# MSSQL bağlantısı pymssql ile ve MSSQL_* ENV değişkenlerinden kurulur (aşağıya bkz.).
# Build context = repo kökü:  docker build -t jumbo:latest .

# --- 1) frontend derleme ---
FROM node:24 AS build
WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build            # -> /app/dist

# --- 2) çalışma imajı: python + nginx (MSSQL için pymssql; ODBC sürücüsü GEREKMEZ) ---
FROM python:3.13-slim-bookworm
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1

# Container saat dilimi: loglar (Python logging + nginx erişim logu) GMT+3 görünsün.
# utcnow() (app/core/timeutil.py) sistem saatinden bağımsız açıkça UTC zorladığından
# DB/iş mantığı bundan ETKİLENMEZ — yalnız log satırlarının görünümü değişir.
ENV TZ=Europe/Istanbul

# pymssql pip tekerlekleri FreeTDS'i kendi içinde barındırır → Microsoft ODBC deposu,
# imza/SHA1 ve libgssapi derdi YOK. Sadece nginx kurulur.
RUN DEBIAN_FRONTEND=noninteractive apt-get update \
 && apt-get install -y --no-install-recommends nginx ca-certificates tzdata libaio1 curl unzip \
 && ln -snf /usr/share/zoneinfo/$TZ /etc/localtime && echo $TZ > /etc/timezone \
 && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

# Oracle Instant Client 19c (v3.9.48): Oracle'dan veri çekerken python-oracledb önce "thin" modu
# (istemcisiz) dener; kullanıcı şifresi eski 10g biçimindeyse (DPY-3015) ya da Oracle 12.1'den
# eskiyse bu istemciyle "thick" moda geçer. 19c, Oracle 11.2 ve üstüne bağlanır; tam "basic"
# paket Türkçe karakter kümelerini (WE8ISO8859P9, TR8MSWIN1254) de içerir.
ARG ORACLE_IC_URL=https://download.oracle.com/otn_software/linux/instantclient/1927000/instantclient-basic-linux.x64-19.27.0.0.0dbru.zip
ENV ORACLE_CLIENT_LIB_DIR=/opt/oracle/instantclient
RUN mkdir -p /opt/oracle && cd /opt/oracle \
 && curl -fsSLo ic.zip "$ORACLE_IC_URL" && unzip -q ic.zip && rm ic.zip \
 && mv instantclient_* instantclient \
 && rm -f instantclient/*jdbc* instantclient/*.jar instantclient/uidrvci instantclient/adrci instantclient/genezi \
 && echo /opt/oracle/instantclient > /etc/ld.so.conf.d/oracle-instantclient.conf && ldconfig

WORKDIR /app
COPY backend/requirements.txt ./
RUN pip install -r requirements.txt && pip install supervisor

COPY backend/ ./
COPY --from=build /app/dist /usr/share/nginx/html
COPY deploy/nginx-allinone.conf  /etc/nginx/nginx.conf
COPY deploy/supervisord.conf     /etc/supervisord.conf
COPY deploy/nginx-entrypoint.sh  /usr/local/bin/nginx-entrypoint.sh
RUN chmod 755 /usr/local/bin/nginx-entrypoint.sh

# MSSQL bağlantısı ENV'den kurulur (kod: config.effective_database_url → mssql+pymssql://...).
# VARSAYILAN = yerel dev veritabanı (jumbo-mssql). Böylece ekstra -e olmadan MSSQL'e bağlanır:
#   docker run --network jumbo-net -p 9080:9080 jumbo:latest
# (hostname 'jumbo-mssql' yalnız jumbo-net ağında çözülür.)
# Yalnız hassas OLMAYAN varsayılanlar imaja gömülür. MSSQL_PASSWORD ve JWT_SECRET imaja
# GÖMÜLMEZ — çalışma anında `-e` / Kubernetes Secret ile verilir (jumbo-k8s.yaml örneğine bakın).
ENV MSSQL_HOST="jumbo-mssql" \
    MSSQL_PORT="1433" \
    MSSQL_USER="sa" \
    MSSQL_DB="JUMBO2"

# OpenShift arbitrary-UID uyumu: yazılabilecek dizinleri GID 0'a aç (grup izni = sahip izni).
# Rastgele UID daima GID 0 üyesidir → bu dizinlere yazabilir. pid/temp zaten /tmp'de (herkese açık).
RUN chgrp -R 0 /app /usr/share/nginx/html /var/lib/nginx /var/log/nginx \
 && chmod -R g=u /app /usr/share/nginx/html /var/lib/nginx /var/log/nginx

# Yerel docker için non-root çalıştığını garanti et (OpenShift bu UID'yi zaten override eder).
USER 1001

EXPOSE 8080 9080
CMD ["supervisord", "-c", "/etc/supervisord.conf"]
