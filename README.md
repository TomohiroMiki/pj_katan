# pj_katan v2.0

カタンの資源獲得期待値と出目別の戦略を確認する、スマートフォン対応のWebアプリです。従来の手入力画面では、3〜6人の期待値を表とレーダーチャートで比較できます。

## ブラウザーで開く

- [旧版の期待値計算](https://tomohiromiki.github.io/pj_katan/classic/) はGitHub Pagesでそのまま使えます。写真認識の追加前のソースは [`classic` ブランチ](https://github.com/TomohiroMiki/pj_katan/tree/classic) に保存しています。
- 写真認識と戦略分析はPythonサーバーが必要です。ブラウザーで起動する場合は [GitHub Codespaces](https://codespaces.new/TomohiroMiki/pj_katan) と [PRの起動手順](https://github.com/TomohiroMiki/pj_katan/pull/1) を使います。

## ローカル起動

Python 3.11以上を用意し、リポジトリのルートで実行します。

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
```

Windows PowerShellでは、仮想環境の有効化は `.\.venv\Scripts\Activate.ps1`、設定ファイルのコピーは `Copy-Item .env.example .env` です。

`.env` に `OPENAI_API_KEY` と `APP_TOKEN` を設定します。利用トークンは、たとえば `python -c "import secrets; print(secrets.token_urlsafe(32))"` で生成できます。アプリの利用を許可する人に利用トークンを共有します。OpenAI APIキーはサーバーのみに設定してください。

```sh
python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

ブラウザで `http://127.0.0.1:8000/` を開きます。既存の期待値画面だけを使う場合は、ブラウザで `index.html` を直接開けます。

## 盤面写真と戦略分析

1. 人数と利用トークンを指定し、盤面全体を上から撮影した写真を読み込みます。認識に失敗した場合は再撮影または手入力に切り替えられます。
2. 元の写真と盤面図を見比べ、タイル・建物・街道・港・盗賊を確認します。認識できなかった情報は未確認の状態で表示されます。駒や港の見落としも補い、空き位置まで確認してチェックを入れます。
3. プレイヤーの色・公開勝利点・資源手札枚数、自分の資源カードと発展カード、サイコロを振るプレイヤーを入力します。銀行在庫が未入力の資源は、在庫が十分と仮定して生産を計算します。銀行交換の受取資源と発展カードの購入は、在庫または山札残数を入力すると候補になります。
4. 出目別に分析すると、2〜12の確率、全員の生産、自分の獲得後の手札、推奨行動と代替案が表示されます。Vで始まるIDは頂点、Eで始まるIDは辺、A1などはタイルです。盤面図の種類と位置の選択欄でIDを確認できます。

分析の対象は基本セットと5〜6人拡張の通常のサイコロ手番です。建設・銀行交換はその出目の処理後に行う単独の候補として評価します。自分の手番で7が出た場合は、捨て札に続く盗賊の移動を評価します。他者の手番では自分に必要な捨て札や資源温存を表示します。初期配置、5〜6人拡張の第2プレイヤーの行動フェーズ、他者との取引成立、略奪するカードの種類、複数手の先読み、勝率シミュレーションは分析対象外です。

盤面写真と分析に必要な入力はOpenAIへ送信されます。写真はサーバーで縮小し、メタデータを除いてから送信します。入力と結果はブラウザ上で管理し、ページを再読み込みするとリセットされます。

## デプロイ

FastAPIを実行できるサービスに配置します。

- ビルドコマンドは `python -m pip install -r requirements.txt` です。
- 起動コマンドの例は `python -m uvicorn app:app --host 0.0.0.0 --port "$PORT"` です。起動環境が提供するポートを使います。
- `OPENAI_API_KEY`、`APP_TOKEN`、必要に応じて `OPENAI_MODEL` をホスティングサービスの環境変数に設定します。公開URLはHTTPSで提供します。
- 認識・分析の合計で、既定の上限は毎分10回、毎日100回です。`API_REQUESTS_PER_MINUTE` と `API_REQUESTS_PER_DAY` で調整できます。レート制限は共有トークンの利用者全体に適用されます。単一インスタンスでデプロイし、`RATE_LIMIT_DB` には書き込み可能な永続ストレージ上のSQLiteファイルを指定します。再起動後も同じファイルを使用してください。
- 画像の上限は5 MB、1,600万画素です。リバースプロキシではJSONでのBase64送信を含め、認識APIのリクエスト本文上限を7 MiB程度に設定してください。
- GitHub Pagesの `/classic/` で、写真認識を追加する前の期待値計算を公開しています。

## テスト

```sh
python -m unittest -v
node test_legacy.cjs
node --check strategy.js
```

テストは合成盤面と画像、模擬OpenAI応答を使います。実際の写真で認識を確認する場合は、APIキーを設定してブラウザから撮影画像を送信してください。
