# Sends one console command to the local test server: python rcon.py status
import socket, sys
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.settimeout(3)
s.sendto(b'\xff\xff\xff\xffrcon local-test ' + ' '.join(sys.argv[1:]).encode(), ('127.0.0.1', 30120))
try:
    while True:
        print(s.recv(65535)[4:].decode('utf-8', 'replace').removeprefix('print ').rstrip())
        s.settimeout(1)
except (socket.timeout, ConnectionResetError):
    pass
