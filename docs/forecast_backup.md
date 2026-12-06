# 計算専用予備サーバーの廃止

Static Web は端末内で NAV LOG を計算します。気象取得に失敗した場合のキャッシュ利用、Run 選択、停止条件は [Local 気象仕様](local_weather.md) を参照してください。旧版で予備計算を利用した保存済み Project は、最後の計算結果と当時の出典をそのまま読み込めます。

[PR #346 の設計・検証記録](https://github.com/Yuto-24/NavMate/pull/346)は旧版の履歴です。旧ホストへの依存を外した候補の本番受入と、旧公開経路の撤去は [旧サーバー廃止手順](server_retirement.md#現在の手順) に従います。
