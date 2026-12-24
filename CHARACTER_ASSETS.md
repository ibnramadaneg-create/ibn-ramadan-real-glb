# Character assets

The primary stage loads the supplied `public/characters/ibn-ramadan/character.glb` with Three.js GLTFLoader. The file is an unchanged copy of the supplied model. Its embedded base color texture is retained. The stage adjusts material roughness and metalness at runtime.

The supplied GLB has one mesh, one material and one embedded PNG. Its scene has a `world` root and a `geometry_0` mesh. It has no skins, bones, animation clips or morph targets. The stage presents the static mesh with subtle scene movement and lighting changes. It does not perform body animation or lip sync.

The model uses Y as its vertical axis. The default camera views it from positive Z, which shows the face in the supplied model. The stage normalizes its display scale using the model bounds.

If the model or WebGL fails, the stage reports the error and offers a retry. The conversation and other controls remain available. The previous procedural character is retained in the source for reference and is not rendered by the primary stage.

For future animated characters, supply a licensed glTF 2.0 model with a documented skeleton and named animation clips or facial morph targets. Test its scale, orientation, texture size and performance on mobile before replacing this asset.
