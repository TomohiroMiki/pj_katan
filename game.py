from collections import Counter, defaultdict
from functools import lru_cache
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Resource = Literal["wood", "brick", "grain", "wool", "ore"]
Color = Literal["red", "blue", "white", "orange", "brown", "green", "purple"]
RESOURCES = list(Resource.__args__)
ROLLS = range(2, 13)
WAYS = {roll: 6 - abs(7 - roll) for roll in ROLLS}
Count = Annotated[int, Field(ge=0, le=100)]
OFFSETS = [(0, -2), (1, -1), (1, 1), (0, 2), (-1, 1), (-1, -1)]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Tile(Model):
    id: str
    resource: Resource | Literal["desert"] | None
    number: int | None


class Building(Model):
    vertex: str
    owner: Color | None
    kind: Literal["settlement", "city"] | None


class Road(Model):
    edge: str
    owner: Color | None


class Port(Model):
    edge: str
    resource: Resource | Literal["any"] | None


class Board(Model):
    size: Literal[19, 30]
    tiles: list[Tile] = Field(max_length=30)
    buildings: list[Building] = Field(max_length=80)
    roads: list[Road] = Field(max_length=110)
    ports: list[Port] = Field(max_length=40)
    robber: str | None


class Recognition(Model):
    board: Board
    uncertainties: list[str]


class Player(Model):
    color: Color
    points: Count
    hand_count: Count


class Game(Model):
    board: Board
    confirmed: Literal[True]
    players: list[Player] = Field(min_length=3, max_length=6)
    me: Color
    turn: Color
    resources: dict[Resource, Count]
    development: dict[Literal["knight", "road_building", "year_of_plenty", "monopoly", "victory_point"], Count]
    playable_knight: bool
    deck_remaining: Count | None
    bank: dict[Resource, Count | None]
    discard: dict[Resource, Count]

    @model_validator(mode="after")
    def validate_state(self):
        colors = {p.color for p in self.players}
        if len(colors) != len(self.players) or self.me not in colors or self.turn not in colors:
            raise ValueError("プレイヤーの色、自分、手番を確認してください。")
        if self.board.size != (30 if len(colors) > 4 else 19):
            raise ValueError("人数に対応する盤面を選んでください。")
        board = self.board
        graph = topology(board.size)
        if set(graph["tiles"]) != {tile.id for tile in board.tiles} or len(board.tiles) != board.size:
            raise ValueError("すべてのタイルを一度ずつ指定してください。")
        for tile in board.tiles:
            if tile.resource is None or (tile.number is not None if tile.resource == "desert"
                                        else tile.number not in WAYS or tile.number == 7):
                raise ValueError(f"{tile.id} の資源と出目を確認してください。")
        if board.robber not in graph["tiles"]:
            raise ValueError("盗賊の位置を指定してください。")
        for entries, key, allowed in (
            (board.buildings, "vertex", graph["vertices"]),
            (board.roads, "edge", graph["edges"]),
            (board.ports, "edge", graph["coast"]),
        ):
            ids = [getattr(entry, key) for entry in entries]
            if len(set(ids)) != len(ids) or any(id_ not in allowed for id_ in ids):
                raise ValueError("盤面上の位置が無効か重複しています。")
        if (any(b.owner not in colors or b.kind is None for b in board.buildings)
                or any(r.owner not in colors for r in board.roads)
                or any(p.resource is None for p in board.ports)):
            raise ValueError("建物・街道の所有者と港の種類を確定してください。")
        occupied = {b.vertex for b in board.buildings}
        if any(a in occupied and b in occupied for a, b in graph["edges"].values()):
            raise ValueError("隣接する頂点に建物を置くことはできません。")
        for color in colors:
            pieces = Counter(b.kind for b in board.buildings if b.owner == color)
            if (pieces["settlement"] > 5 or pieces["city"] > 4
                    or sum(r.owner == color for r in board.roads) > 15):
                raise ValueError("プレイヤーの駒数が上限を超えています。")
        hand = sum(self.resources.values())
        if next(p.hand_count for p in self.players if p.color == self.me) != hand:
            raise ValueError("自分の公開手札枚数と資源カードの合計が一致しません。")
        if self.playable_knight and not self.development.get("knight"):
            raise ValueError("使用可能な騎士カードの枚数を確認してください。")
        if self.discard and (sum(self.discard.values()) != (hand // 2 if hand > 7 else 0)
                             or any(n > self.resources.get(r, 0) for r, n in self.discard.items())):
            raise ValueError("7が出た場合の捨て札の内訳を確認してください。")
        return self


@lru_cache
def topology(size):
    # 整数座標を共有し、隣接タイルの頂点と辺を同一視する。
    rows = [3, 4, 5, 4, 3] if size == 19 else [3, 4, 5, 6, 5, 4, 3]
    tiles, vertices, edge_counts = {}, {}, Counter()
    for row, width in enumerate(rows):
        for column in range(width):
            x, y = 2 * column - width + 1, 3 * row
            corners = [(x + dx, y + dy) for dx, dy in OFFSETS]
            for coordinate in corners:
                vertices.setdefault(coordinate, f"V{len(vertices) + 1}")
            ids = [vertices[c] for c in corners]
            edge_counts.update(tuple(sorted(pair)) for pair in zip(ids, ids[1:] + ids[:1]))
            tiles[f"{chr(65 + row)}{column + 1}"] = {"center": (x, y), "vertices": ids}
    edges = {f"E{i}": edge for i, edge in enumerate(edge_counts, 1)}
    return {"tiles": tiles, "vertices": {v: c for c, v in vertices.items()}, "edges": edges,
            "coast": [id_ for id_, edge in edges.items() if edge_counts[edge] == 1]}


def production(game, roll, graph):
    buildings = {b.vertex: b for b in game.board.buildings}
    gains = {p.color: dict.fromkeys(RESOURCES, 0) for p in game.players}
    for tile in game.board.tiles:
        if tile.id == game.board.robber or tile.number != roll:
            continue
        for vertex in graph["tiles"][tile.id]["vertices"]:
            if vertex in buildings:
                b = buildings[vertex]
                gains[b.owner][tile.resource] += 2 if b.kind == "city" else 1
    # 在庫不足時は受取人が一人の場合に限り残数を渡す。
    for resource in RESOURCES:
        stock = game.bank.get(resource)
        receivers = [cards for cards in gains.values() if cards[resource]]
        if stock is not None and sum(cards[resource] for cards in receivers) > stock:
            for cards in receivers:
                cards[resource] = stock if len(receivers) == 1 else 0
    return gains


COSTS = {
    "settlement": {"wood": 1, "brick": 1, "grain": 1, "wool": 1},
    "city": {"grain": 2, "ore": 3},
    "road": {"wood": 1, "brick": 1},
    "development": {"grain": 1, "wool": 1, "ore": 1},
}


def actions(game, roll, hand, gained, graph):
    own_turn = game.turn == game.me
    def robber_moves(via):
        opponents = {p.color for p in game.players if p.color != game.me
                     and p.hand_count + sum(gained[p.color].values()) > 0}
        buildings = {b.vertex: b.owner for b in game.board.buildings}
        for target, tile in graph["tiles"].items():
            if target == game.board.robber:
                continue
            victims = sorted({buildings.get(v) for v in tile["vertices"]} & opponents)
            # 7の捨て札で誰の手札が残るかは公開枚数から判断できる。
            for victim in victims or [None]:
                yield {"kind": "robber", "target": target, "victim": victim, "via": via}

    if roll == 7 and own_turn:
        # 7では捨て札と盗賊の処理が先。未知の略奪カードも予算に入れない。
        return list(robber_moves("seven"))
    discard_due = roll == 7 and sum(game.resources.values()) > 7
    candidates = [{"kind": "discard" if discard_due else "save"}]
    if not own_turn:
        return candidates
    buildings = {b.vertex: b for b in game.board.buildings}
    roads = {r.edge: r.owner for r in game.board.roads}
    own_roads = [graph["edges"][edge] for edge, owner in roads.items() if owner == game.me]
    connected = {vertex for edge in own_roads for vertex in edge}
    own_vertices = {v for v, building in buildings.items() if building.owner == game.me}
    pieces = Counter(buildings[v].kind for v in own_vertices)
    neighbors = defaultdict(set)
    for a, b in graph["edges"].values():
        neighbors[a].add(b)
        neighbors[b].add(a)

    def affordable(kind):
        return all(hand[r] >= cost for r, cost in COSTS[kind].items())

    if pieces["settlement"] < 5 and affordable("settlement"):
        candidates.extend({"kind": "settlement", "target": v} for v in graph["vertices"]
                          if v in connected and v not in buildings and not neighbors[v].intersection(buildings))
    if pieces["city"] < 4 and affordable("city"):
        candidates.extend({"kind": "city", "target": v} for v in buildings
                          if v in own_vertices and buildings[v].kind == "settlement")
    network = own_vertices | (connected - buildings.keys())
    if len(own_roads) < 15 and affordable("road"):
        candidates.extend({"kind": "road", "target": e} for e, ends in graph["edges"].items()
                          if e not in roads and network.intersection(ends))
    if game.deck_remaining and affordable("development"):
        candidates.append({"kind": "development"})
    owned_ports = {port.resource for port in game.board.ports
                   if own_vertices.intersection(graph["edges"][port.edge])}
    for give in RESOURCES:
        rate = 2 if give in owned_ports else 3 if "any" in owned_ports else 4
        if hand[give] < rate:
            continue
        for receive in RESOURCES:
            stock = game.bank.get(receive)
            if receive != give and stock is not None and stock > sum(cards[receive] for cards in gained.values()):
                candidates.append({"kind": "trade", "give": give, "receive": receive, "rate": rate})
    if game.playable_knight:
        candidates.extend(robber_moves("knight"))
    return candidates


def calculate(game):
    graph = topology(game.board.size)
    expected = {p.color: dict.fromkeys(RESOURCES, 0.0) for p in game.players}
    scenarios = []
    total = sum(game.resources.values())
    for roll in ROLLS:
        gained = production(game, roll, graph)
        hand = {r: game.resources.get(r, 0) + gained[game.me][r] for r in RESOURCES}
        discard_pending = roll == 7 and total > 7 and not game.discard
        if roll == 7 and game.discard:
            hand = {r: n - game.discard.get(r, 0) for r, n in hand.items()}
        for color, cards in gained.items():
            for resource, amount in cards.items():
                expected[color][resource] += amount * WAYS[roll] / 36
        options = actions(game, roll, hand, gained, graph)
        scenarios.append({"roll": roll, "ways": WAYS[roll], "probability": WAYS[roll] / 36,
                          "gains": gained, "hand": None if discard_pending else hand,
                          "discard_count": total // 2 if roll == 7 and total > 7 else 0,
                          "actions": [{"id": idx, **action} for idx, action in enumerate(options)]})
    return {"expected": expected, "scenarios": scenarios}
