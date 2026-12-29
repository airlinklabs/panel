# A small machine with systemd, to run tests/install.sh for distributions that CI has no runner for.
ARG BASE
FROM $BASE
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends systemd systemd-sysv dbus sudo ca-certificates curl iproute2 kmod procps >/dev/null \
  && rm -f /etc/machine-id /usr/sbin/policy-rc.d && systemctl mask systemd-firstboot.service
VOLUME ["/var/lib/docker", "/var/lib/containerd"]
STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd", "--system"]
