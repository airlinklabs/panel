---

title: Databases
description: Databases for servers, with a small browser for tables.
---

## Add a database host

Airlink does not install a database server. Connect one you have: **Administration → Nodes → Database hosts**. MariaDB, MySQL, PostgreSQL, Redis and Valkey work.

The login must be allowed to create users and databases. For MariaDB:

```sql
CREATE USER 'airlink'@'%' IDENTIFIED BY 'a-long-password';
GRANT ALL PRIVILEGES ON *.* TO 'airlink'@'%' WITH GRANT OPTION;
```

If the host runs on the node itself, its address is private, and servers may not reach private addresses. Open the port for them in [`daemon.toml`](../configuration/#the-daemon):

```toml
[network]
allow_host_ports = [3306]
```

## Use a database

**Databases → Create database** on a server shows the host, name, user and password for the settings of your plugin. How many a server can have is one of its limits.

- **Allowed hosts** limits from where the login works. `%` allows every address.
- **Set a new password** replaces the password. Change it in your plugin too.
- **Tables** opens the browser: read and edit rows, and run SQL. **Allow changes** is off at first, and then the database itself refuses everything that would change data.
- **Import** and **Export** use a file in the folder of the server.

The browser uses the login of the server's own database, so it cannot see others.
