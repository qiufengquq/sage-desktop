-- 账户信息：邮箱
--
-- 只保存在本机，不参与同步、不上传；可以为空（用户不填时不强制）。
-- 水平 / 目标水平 / 学习目标仍保留在 user_profiles 中：
-- 它们不再由设置页编辑，而是由测评结果与学习模型推算后写入。

ALTER TABLE user_profiles ADD COLUMN email TEXT NOT NULL DEFAULT '';
