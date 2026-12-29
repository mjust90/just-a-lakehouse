"""Import for its effect: *.localhost is this computer. Browsers and curl know that, the resolver of many Linux systems does not."""
import socket

_getaddrinfo = socket.getaddrinfo


def _local(host, *args, **kwargs):
    return _getaddrinfo("127.0.0.1" if isinstance(host, str) and host.endswith(".localhost") else host, *args, **kwargs)


socket.getaddrinfo = _local
