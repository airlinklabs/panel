#!/bin/sh
exec /opt/airlink/node --disable-warning=ExperimentalWarning /opt/airlink/server/cli.js "$@"
