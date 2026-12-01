禁止主动写测试和进行代码测试
禁止主动读取图片占用上下文，需单独允许
每次提交所有更改，包括用户的更改
更改后编译新版本并启动 ./bin/roxy-player -addr 127.0.0.1:8090 -music /home/ysltr/音乐 -cache /tmp/roxy-real-cache -log-level warn
