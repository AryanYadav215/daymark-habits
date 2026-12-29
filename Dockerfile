FROM python:3.13-slim
WORKDIR /app
COPY server/requirements-google.txt /tmp/requirements-google.txt
RUN pip install --no-cache-dir waitress==3.0.2 -r /tmp/requirements-google.txt \
    && useradd --system --user-group daymark \
    && install -d -o daymark -g daymark /app/data
COPY docs ./docs
COPY server ./server
USER daymark
ENV PYTHONDONTWRITEBYTECODE=1 DAYMARK_DB=/app/data/daymark.sqlite
EXPOSE 4173
CMD ["waitress-serve", "--host=0.0.0.0", "--port=4173", "--max-request-body-size=8500000", "server.wsgi:application"]
