"""Offline sprite pipeline: raw generations -> game-ready MASTER atlas -> shipped atlas + set.json (format 1).

See README.md in this folder (how the loop runs) (the format rules R1-R10) and clientGodot/docs/sprites.md (the contract with the client).
Run from art/scripts:  python -B -m sprite_pipeline --help
"""

PIPELINE = 'sprite_pipeline 1'
FORMAT = 1
