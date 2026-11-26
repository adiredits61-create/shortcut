# ShortCut UI: static files behind nginx, proxying /api and /videos to OpenShorts.
FROM nginx:1.27-alpine
ENV BACKEND_URL=http://backend:8000
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY web/ /usr/share/nginx/html/
EXPOSE 80
