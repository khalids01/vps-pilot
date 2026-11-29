FROM localhost/vps-pilot-app-deploy-fixture:latest
USER root
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server && rm -rf /var/lib/apt/lists/* && useradd -m -s /bin/bash git && usermod -p '' git && mkdir -p /run/sshd
USER git
WORKDIR /home/git
