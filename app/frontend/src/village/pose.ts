/** aRig.y indica lado e segmento. aRig.z guarda a escala do corpo.
 * iAnim = fase, amplitude do passo/gesto, frequência, atividade.
 * 0 livre, 1 colo, 2 conversa, 3 horta, 4 colo duplo, 5 feira.
 */
export const poseVertex = `
vec3 transformed = position;
float bone = abs(aRig.y);
float side = sign(aRig.y);
float sizeBody = aRig.z;
if (sizeBody > 0.0) {
  vec3 p = position / sizeBody;
  float mode = iAnim.w;
  bool carry = mode == 1.0 || mode == 4.0;
  bool dig = mode == 3.0;
  float phase = uTime * iAnim.z + iAnim.x;
  float wave = sin(phase);
  float stride = (mode == 0.0 || carry) ? iAnim.y * wave : 0.0;
  float breath = sin(1.55*uTime + iAnim.x);
  // A enxada sobe devagar, desce e arrasta a terra antes de voltar.
  float cycle = fract(phase / 6.2831853);
  float lift = dig ? smoothstep(0.0,0.46,cycle) - smoothstep(0.49,0.73,cycle) : 0.0;
  float reach = dig ? smoothstep(0.18,0.7,cycle) - smoothstep(0.74,1.0,cycle) : 0.0;
  float lean = dig ? 0.54 - 0.41*lift + 0.11*reach : carry ? 0.0 : 0.016*breath;
  mat2 bend = mat2(cos(lean),sin(lean),-sin(lean),cos(lean));
  vec3 grip = vec3(0.0, 1.0+0.27*lift, 0.37+0.23*reach);
  float angle = 0.94 - 1.12*lift;
  vec3 shaft = vec3(-0.24,-sin(angle),cos(angle)*0.97);
  shaft = normalize(shaft);
  if (bone == 3.0) {
    vec3 across = normalize(cross(vec3(0,1,0),shaft));
    p = dig ? grip + shaft*p.y + across*p.x + cross(across,shaft)*p.z : vec3(0);
  } else if (bone == 1.25) {
    // Sob a saia longa o sapato avança rente ao chão.
    p.z -= side*stride*0.52;
    p.y += max(0.0,-side*cos(phase))*iAnim.y*0.046;
  } else if (bone == 1.0) {
    float a = side*stride;
    float knee = max(0.0, -side*cos(phase))*iAnim.y*0.85;
    float flex = knee*(1.0-smoothstep(0.39,0.51,p.y));
    p.yz = mat2(cos(flex),sin(flex),-sin(flex),cos(flex))*(p.yz-vec2(0.46,0))+vec2(0.46,0);
    p.yz = mat2(cos(a),sin(a),-sin(a),cos(a))*(p.yz-vec2(0.9,0))+vec2(0.9,0);
  } else if (bone > 0.0) {
    vec3 shoulder = vec3(side*0.204,1.46,sizeBody > 0.94 && sizeBody < 0.99 ? 0.046 : 0.0);
    shoulder.yz = bend*(shoulder.yz-vec2(0.9,0))+vec2(0.9,0);
    float swing = side*stride*0.82;
    vec3 hand = shoulder + vec3(side*0.062,-0.638*cos(swing),0.064+0.63*sin(swing));
    if (dig) hand = grip - side*0.155*shaft;
    if (carry) hand = vec3(side*(mode == 4.0 ? 0.20 : 0.11),1.105+side*0.024,0.335);
    if (mode == 2.0 && side > 0.0) hand = vec3(0.28+0.08*breath,0.97+iAnim.y*(0.55+0.29*wave),0.39);
    if (mode == 5.0) hand = vec3(side*0.15,1.09+0.06*wave,0.32+0.145*side*wave);
    // Duas articulações. A mão fica no alvo mesmo ao inclinar o tronco.
    vec3 delta = hand-shoulder;
    vec3 axis = normalize(delta);
    vec3 pole = vec3(side*0.48,-1,-0.55);
    vec3 elbow = (shoulder+hand)*0.5 + normalize(pole-axis*dot(axis,pole))*sqrt(max(0.0,0.1089-dot(delta,delta)*0.25));
    bool lower = bone > 1.5;
    vec3 start = lower ? elbow : shoulder;
    vec3 link = (lower ? hand : elbow)-start;
    vec3 lateral = normalize(cross(link,vec3(0,0,-1)));
    p = start + link*(p.y/0.33) + lateral*p.x + normalize(cross(lateral,link))*p.z;
  } else {
    float weight = smoothstep(0.88,1.08,p.y);
    p.yz = mix(p.yz,bend*(p.yz-vec2(0.9,0))+vec2(0.9,0),weight);
    if (!dig && !carry) {
      float yaw = smoothstep(1.55,1.64,p.y)*(0.11*sin(uTime*0.77+iAnim.x)+0.04*breath);
      p.xz = mat2(cos(yaw),sin(yaw),-sin(yaw),cos(yaw))*p.xz;
    }
    p.z -= stride*p.x*0.85*(1.0-smoothstep(0.0,0.85,p.y));
  }
  transformed = p*sizeBody;
}
`
