# donchian-rotation

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/lugasprahara/donchian-rotation/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/lugasprahara/donchian-rotation/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A Donchian channel-breakout rotation bot that trades the four tokenized US stocks (NVDAx, QQQx, SPYx and TSLAx) against USDC on 1-minute bars with $1,000 of paper money. A symbol becomes a candidate when its close breaks the highest close of its prior 240 bars; candidates are ranked by 240-bar momentum and the strongest are bought, holding at most 3 positions at 32% of equity each, with entries and exits staged in two tranches and a 30-bar cooldown after each full exit. The bot is fully deterministic and speaks the bars-replay NDJSON protocol on stdin/stdout. On the kit's dev window it graded +7.03 USDC net PnL over 32 trades with a maximum drawdown of 1.21%.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=aes5np1n&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
