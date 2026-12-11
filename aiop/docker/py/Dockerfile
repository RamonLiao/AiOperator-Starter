# Docker 模式的後端基底映像:python:3.13-slim(多架構 manifest list digest,2026-12-10 取得;arm64 與 x86 都能拉)。
# tag 與平台執行環境相同、uid 相同;launcher.py 與 requirements.lock 與平台版逐位元組一致,勿手改。
FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
COPY requirements.lock /tmp/requirements.lock
RUN pip install --require-hashes --no-cache-dir -r /tmp/requirements.lock \
 && rm -f /tmp/requirements.lock \
 && useradd -u 10001 -M -s /usr/sbin/nologin app
COPY launcher.py /opt/launcher.py
ENV PYTHONPATH=/app/deps:/app PYTHONDONTWRITEBYTECODE=1
USER 10001
CMD ["python","-I","/opt/launcher.py"]
