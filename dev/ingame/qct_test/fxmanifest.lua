-- Test helper for the local server only: runs Lua on the connected client. Never put this on a real server.
fx_version 'cerulean'
game 'gta5'
lua54 'yes'
dependency 'spawnmanager'
client_script 'client.lua'
server_script 'server.lua'
