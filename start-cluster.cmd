@echo off
setlocal
rem Start the board broker in LAN mode for two PCs (Account A on this PC, Account B on PC 2).
rem Keep this window open. The join code is printed below and saved in .agents\board\join.json.
cd /d "%~dp0"
call "%~dp0live-board.cmd" --lan %*
