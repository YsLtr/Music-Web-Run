禁止主动写测试和进行代码测试
禁止主动读取图片占用上下文，需单独允许
每次提交所有更改，包括用户的更改
更改后编译新版本并启动 ./bin/mwr -addr 127.0.0.1:8090 -music /home/ysltr/音乐 -cache /tmp/mwr-real-cache -log-level warn
禁止在未要求的情况下将程序部署到远端服务器，禁止使用SCP上传
禁止在未明显要求的情况下修改代码